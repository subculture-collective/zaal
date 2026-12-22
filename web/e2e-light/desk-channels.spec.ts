// The desk's channel switcher: who sees it, and what each role opens.
import { signInAsStreamer } from "../e2e-visual/streamer.ts";
import { chatSocket, expect, test } from "./api.ts";

const grant = (role: string) => ({ role, changed_at: "2026-01-10T18:00:00Z" });

test("a helper switches between channels, and each role opens what it allows", async ({ page }) => {
  let channels = [
    { channel: "Bruno", roles: [grant("helper")] },
    { channel: "carla", roles: [grant("moderator")] },
    { channel: "dora", roles: [grant("vip")] },
  ];
  await chatSocket(page, { "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "viewer" } });
    if (path === "/api/me/roles") return route.fulfill({ json: { roles: [], channels } });
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk");
  await expect(page.getByText("Choose a channel above to help run it.")).toBeVisible();
  const switcher = page.getByRole("combobox", { name: "Channel", exact: true });
  await expect(switcher.locator("option")).toHaveText([
    "Choose a channel",
    "Bruno · Deck helper",
    "carla · Moderator",
    "dora · VIP",
  ]);

  await switcher.selectOption({ label: "Bruno · Deck helper" });
  await expect(page).toHaveURL(/\/desk\?channel=bruno$/);
  await expect(page.getByRole("region", { name: "Team availability" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Markers" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open moderation console" })).toHaveCount(0);

  await switcher.selectOption({ label: "carla · Moderator" });
  await expect(page).toHaveURL(/\/desk\?channel=carla$/);
  await expect(page.getByRole("region", { name: "Markers" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open moderation console" })).toHaveAttribute(
    "href",
    "/moderate?broadcast=carla.hang",
  );

  // Every role revoked: the switcher is gone at the next load.
  channels = [];
  await page.reload();
  await expect(page.getByRole("heading", { name: "Producer desk for carla" })).toBeVisible();
  await expect(switcher).toHaveCount(0);
});

test("a streamer's own desk offers the channels they help run", async ({ page }) => {
  await signInAsStreamer(page);
  await page.route("**/api/me/roles", (route) =>
    route.fulfill({
      json: { roles: [], channels: [{ channel: "carla", roles: [grant("moderator")] }] },
    }),
  );
  await page.goto("/desk");
  await expect(
    page.getByRole("combobox", { name: "Channel", exact: true }).locator("option"),
  ).toHaveText(["alice · Your channel", "carla · Moderator"]);
});
