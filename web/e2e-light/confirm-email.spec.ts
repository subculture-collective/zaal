// A signed-in account whose address is not confirmed is offered a new confirmation link.
import { expect, test } from "./api.ts";

test("an unconfirmed account can ask for a confirmation link", async ({ page }) => {
  let sent = 0;
  const user = {
    email: "viewer@example.com",
    name: "viewer",
    role: "viewer",
    email_verified: false,
  };
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const reply: Record<string, unknown> = {
      "/api/me": user,
      "/api/me/sessions": { sessions: [] },
      "/api/me/two-factor": { available: true, enabled: false, backup_codes_left: 0 },
      "/api/passkeys": { passkeys: [] },
    };
    if (pathname === "/api/me/email/verify") {
      sent++;
      return route.fulfill({ status: 202, json: { status: "check your email" } });
    }
    if (pathname in reply) return route.fulfill({ json: reply[pathname] });
    return route.fallback();
  });
  await page.goto("/account#confirm-email");
  const prompt = page.getByRole("form", { name: "Confirm your email address" });
  await expect(prompt).toContainText("viewer@example.com is not confirmed yet");
  await prompt.getByRole("button", { name: "Send a confirmation link" }).click();
  await expect(prompt).toContainText("We sent a link to viewer@example.com");
  expect(sent).toBe(1);
});
