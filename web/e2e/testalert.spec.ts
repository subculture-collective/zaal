// The desk's test alert against the real stack: the paired alerts source shows it, while the
// desk's feed and the channel's history leave it out.
import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { control } from "./stack.ts";

test("a test alert reaches the alerts source and nothing else", async ({ page, browser }) => {
  const channel = `t${unique()}`;
  await signUp(page, channel, "streamer");
  const overlay = await browser.newPage();
  const viewer = await browser.newPage();
  try {
    await page.goto(`${control.webUrl}/desk`);
    await expect(page.getByText("Connected", { exact: true })).toBeVisible();
    const pair = await page.request.post(`${control.webUrl}/api/channel/events/pair`);
    expect(pair.ok()).toBeTruthy();
    await overlay.goto("/alerts.html");
    await overlay.getByLabel("Pairing code").fill((await pair.json()).code);
    await overlay.getByRole("button", { name: "Pair", exact: true }).click();
    await expect
      .poll(() => overlay.evaluate(() => !!localStorage.getItem("zaal.event-source")))
      .toBe(true);

    await openSection(page, "Overlays and goals");
    await page.getByRole("combobox", { name: "Alert type" }).selectOption("raid.in");
    const rows = overlay.locator("#overlay > div");
    // The source may still be connecting, and there is no replay, so send until one shows.
    await expect(async () => {
      await page.getByRole("button", { name: "Send test alert" }).click();
      await expect(rows.first()).toHaveText("Raid from a test channel with 10 viewers", {
        timeout: 2000,
      });
    }).toPass();

    // A real follow is kept and listed; the tests before it were not.
    const follower = `v${unique()}`;
    await signUp(viewer, follower);
    expect(
      (await viewer.request.put(`${control.webUrl}/api/channels/${channel}/follow`)).ok(),
    ).toBeTruthy();
    await expect
      .poll(async () => {
        const reply = await page.request.get(`${control.webUrl}/api/channel/events`);
        return (await reply.json()).events.map((event: { type: string }) => event.type);
      })
      .toEqual(["follow"]);

    await openSection(page, "Live controls");
    await expect(page.getByText(`${follower} followed`)).toBeVisible();
    await expect(page.getByText(/raid\.in|Raid from/)).toHaveCount(0);
  } finally {
    await overlay.close();
    await viewer.close();
  }
});
