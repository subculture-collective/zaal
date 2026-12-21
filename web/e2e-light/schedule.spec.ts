// The schedule on a channel's Home tab while its streamer is on a break.
import { expect, test } from "./api.ts";

test("says until when the channel is on a break", async ({ page }) => {
  const day = 86_400_000;
  const ends = new Date(Date.now() + 7 * day);
  await page.route("**/api/channels/alice/schedule", (route) =>
    route.fulfill({
      json: {
        streams: [],
        enabled: false,
        vacation: {
          starts_at: new Date(Date.now() - day).toISOString(),
          ends_at: ends.toISOString(),
        },
      },
    }),
  );
  await page.goto("/@alice");
  const schedule = page.getByRole("region", { name: "Stream schedule" });
  await expect(schedule).toContainText("On a break until ");
  await expect(schedule).not.toContainText("No upcoming streams.");
});
