// The bell's My channel tab, as a signed-in streamer: the unread count, the entries and their
// links, and the read mark sent to the server.
import { expect, test } from "./api.ts";

const at = Date.parse("2026-01-15T19:00:00Z") * 1000;

test("the bell lists what happened on the channel and marks it read", async ({ page }) => {
  let seen = at - 1;
  const events = [
    { id: "c", at: at + 2, type: "appeal", value: "River" },
    { id: "b", at, type: "follow" },
    { id: "a", at: at - 5, type: "redemption", value: "Cy redeemed Hydrate" },
  ];
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/follows") return route.fulfill({ json: { channels: [] } });
    if (path === "/api/me/follow-alerts") return route.fulfill({ json: { show_name: true } });
    if (path === "/api/channel/events/away")
      return route.fulfill({
        json: { events, seen, unread: events.filter((event) => event.at > seen).length },
      });
    if (path === "/api/channel/events/seen") {
      seen = route.request().postDataJSON().at;
      return route.fulfill({ status: 204 });
    }
    return route.fallback();
  });
  await page.goto("/browse");
  const bell = page.getByRole("button", { name: /^Notifications/ });
  await expect(bell).toHaveAccessibleName("Notifications, 2 unread");
  await bell.click();
  await expect(page.getByText("No one you follow is live.")).toBeVisible();

  await page.getByRole("menuitemradio", { name: "My channel (2)" }).click();
  const menu = page.getByRole("menu", { name: "Notifications" });
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveText([
    /^River appealed a chat ban.*Review and appeals$/,
    /^A hidden follower followed.*Live controls$/,
    /^Cy redeemed Hydrate.*Channel points$/,
  ]);
  // What was new stays marked while the tab shows; the count clears.
  await expect(menu.locator("[data-unread]")).toHaveCount(2);
  await expect(bell).toHaveAccessibleName("Notifications");
  await expect.poll(() => seen).toBe(at + 2);
  await expect(items.first()).toHaveAttribute("href", "/desk#review");

  // The mark is the server's: another page load starts from it.
  await page.reload();
  await expect(bell).toHaveAccessibleName("Notifications");
  await bell.click();
  await page.getByRole("menuitemradio", { name: "My channel" }).click();
  await expect(menu.locator("[data-unread]")).toHaveCount(0);
  await menu.getByRole("menuitem", { name: /redeemed/ }).click();
  await expect(page).toHaveURL(/\/desk#points$/);
});
