import { expect, test } from "@playwright/test";
import { sectionLink } from "./sections.ts";
import { control } from "./stack.ts";

test("an admin previews shared impact, cancels, confirms and lifts a temporary ban", async ({
  page,
}) => {
  let role = "viewer";
  let enabled = false;
  let active = false;
  const ban = {
    id: "test-ban",
    minutes: 15,
    reason: "Repeated spam",
    expires_at: "2031-01-01T15:00:00Z",
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/me")
      return route.fulfill({ json: { role, name: "sailor", email: "sailor@example.com" } });
    if (path === "/api/admin/ip-bans")
      return route.fulfill({ json: { enabled, bans: active ? [ban] : [] } });
    if (path === "/api/admin/ip-bans/preview") {
      expect(request.postDataJSON()).toEqual({
        address: "2001:db8::8",
        minutes: 15,
        reason: "Repeated spam",
      });
      return route.fulfill({
        json: {
          preview: ban,
          scope: "Blocks sign-in and sending chat.",
          warning: "Everyone sharing this address will be affected.",
        },
      });
    }
    if (path.endsWith("/confirm") || path.endsWith("/revoke")) {
      expect(request.postDataJSON()).toEqual({ id: ban.id });
      active = path.endsWith("/confirm");
      return route.fulfill({ json: ban });
    }
    return route.fulfill({ status: 503, json: { error: "Unavailable" } });
  });
  const panel = page.getByRole("region", { name: "Temporary IP bans" });
  await page.goto(`${control.accountUrl}#security`);
  await expect(sectionLink(page, "Security")).toBeVisible();
  await expect(panel).toHaveCount(0);
  role = "admin";
  await page.reload();
  await expect(page.getByRole("status")).toContainText("admin");
  await expect(panel).toHaveCount(0);
  enabled = true;
  await page.reload();
  for (const action of ["Cancel", "Confirm ban"]) {
    await panel.getByLabel("Exact IPv4 or IPv6 address").fill("2001:db8::8");
    await panel.getByLabel("Minutes").fill("15");
    await panel.getByLabel("Reason").selectOption("Repeated spam");
    await panel.getByText("Preview ban").click();
    await expect(panel).toHaveClass(/rr-block/);
    await expect(panel.getByText(/Everyone sharing/)).toBeVisible();
    await expect(panel.getByText(/Blocks sign-in/)).toBeVisible();
    await expect(panel.getByText(/2001:db8::8 for 15 minutes/)).toBeVisible();
    expect(active).toBe(false);
    await panel.getByText(action, { exact: true }).click();
  }
  await expect(panel.getByText(/test-ban/)).toBeVisible();
  await panel.getByText("Lift ban").click();
  await expect(panel.getByText("No active IP bans.")).toBeVisible();
});
