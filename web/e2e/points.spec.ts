import { expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";

async function participants(owner: Page, viewer: Page) {
  const channel = "p" + unique();
  await signUp(owner, channel, "streamer");
  await signUp(viewer, "v" + unique());
  const follow = await viewer.request.put(`${control.webUrl}/api/channels/${channel}/follow`);
  expect(follow.ok()).toBeTruthy();
  await owner.goto(`${control.webUrl}/desk.html`);
  return { channel, watch: `${control.webUrl}/?broadcast=${channel}.hang` };
}

test("redeem with private text, show the alert, refund and fulfil from the desk", async ({
  page,
  browser,
}) => {
  const viewer = await browser.newPage();
  const overlay = await browser.newPage();
  try {
    const { watch } = await participants(page, viewer);
    await page.getByLabel("Reward title").fill("Play a song");
    await page.getByLabel("Point cost").fill("300");
    await page.getByLabel("Stock (").fill("1");
    await page.getByLabel("Allow viewer text").check();
    await page.getByLabel("Show in alert overlay").check();
    await page.getByRole("button", { name: "Add reward" }).click();
    await expect(page.getByText("Reward added.")).toBeVisible();
    const pair = await page.request.post(`${control.webUrl}/api/channel/events/pair`);
    expect(pair.ok()).toBeTruthy();
    await overlay.goto("/alerts.html");
    await overlay.getByLabel("Pairing code").fill((await pair.json()).code);
    await overlay.getByRole("button", { name: "Pair", exact: true }).click();
    await expect
      .poll(() => overlay.evaluate(() => !!localStorage.getItem("zaal.event-source")))
      .toBe(true);
    await viewer.goto(watch);
    await viewer.getByLabel("Message for the streamer").fill("private request");
    const redeem = viewer.getByRole("button", { name: "Redeem for 300 points" });
    await redeem.click();
    await expect(viewer.getByText("Play a song queued for 300 points.")).toBeVisible();
    await expect(overlay.locator("#overlay")).toContainText("redeemed Play a song");
    await expect(overlay.locator("#overlay")).not.toContainText("private request");
    await expect(page.getByText("private request")).toBeVisible({ timeout: 12000 });
    await page.getByRole("button", { name: "Refund", exact: true }).click();
    await expect(page.getByText("Points refunded.")).toBeVisible();
    await expect(page.getByText("private request")).toHaveCount(0);
    await redeem.click();
    await page.getByRole("button", { name: "Fulfil", exact: true }).click({ timeout: 12000 });
    await expect(page.getByText("Reward fulfilled.")).toBeVisible();
  } finally {
    await viewer.close();
    await overlay.close();
  }
});
