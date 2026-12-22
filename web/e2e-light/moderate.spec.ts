import { chatSocket, expect, test } from "./api.ts";

test("the result of an action taken while the channel loads is not replaced", async ({ page }) => {
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/me") return route.fulfill({ json: { name: "mo", role: "moderator" } });
    if (pathname === "/api/chat/token") return route.fulfill({ json: { token: "t", name: "mo" } });
    if (pathname === "/api/reports") return route.fulfill({ json: { reports: [] } });
    if (pathname.endsWith("/watch/warnings")) return route.fulfill({ json: [] });
    return route.fallback();
  });
  let finish = () => {};
  const loaded = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const held = { id: "1", user_id: "u1", user: "sam", text: "see this link", received_at_ms: 1 };
  await chatSocket(page, {
    "chat:history": { messages: [] },
    "chat:pending": () => loaded.then(() => ({ messages: [held], hold_links: true })),
    "chat:links": {},
  });
  await page.goto("/moderate?broadcast=alice.hang");

  await page.getByLabel("Hold messages with links for review").check();
  const status = page.getByRole("status").first();
  await expect(status).toHaveText("done: links");
  finish();
  await expect(page.getByRole("list", { name: "Held for review" })).toContainText("see this link");
  await expect(status).toHaveText("done: links");
});
