import { expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { openGroup, openSettings } from "./settings-menu.ts";
import { control } from "./stack.ts";

async function participants(owner: Page, viewer: Page) {
  const channel = `p${unique()}`;
  await signUp(owner, channel, "streamer");
  await signUp(viewer, `v${unique()}`);
  const follow = await viewer.request.put(`${control.webUrl}/api/channels/${channel}/follow`);
  expect(follow.ok()).toBeTruthy();
  await owner.goto(`${control.webUrl}/desk`);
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
    await openSection(page, "Points and rewards");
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
    const draft = viewer.getByLabel("Message", { exact: true });
    await draft.fill("still typing");
    const rewards = viewer.getByRole("button", { name: /Rewards$/ });
    await rewards.click();
    await expect(viewer.getByRole("dialog", { name: "Rewards" })).toBeVisible();
    await viewer.keyboard.press("Escape");
    await expect(rewards).toBeFocused();
    await expect(draft).toHaveValue("still typing");
    await rewards.click();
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

test("open, stake, hide, lock and settle, then cancel a chat prediction", async ({
  page,
  browser,
}) => {
  test.setTimeout(150000);
  const viewer = await browser.newPage();
  const source = await browser.newPage();
  try {
    const { watch, channel } = await participants(page, viewer);
    await openSection(page, "Polls and giveaways");
    await page.getByLabel("Prediction question").fill("Who wins?");
    await page.getByLabel("Outcomes (").fill("Red | Blue");
    await page.getByLabel("Window in seconds").fill("30");
    await page.getByLabel("Stake limit").fill("300");
    await page.getByRole("button", { name: "Open prediction" }).click();
    await expect(page.getByText("Prediction opened.")).toBeVisible();
    await source.goto(await page.getByLabel("Prediction source URL").inputValue());
    await expect(source.getByText("Who wins?")).toBeVisible();
    await viewer.goto(watch);
    const panel = viewer.getByRole("region", { name: "Prediction", exact: true });
    await panel.getByLabel("Outcome").selectOption("1");
    await panel.getByLabel("Stake (").fill("300");
    await panel.getByRole("button", { name: "Stake points" }).click();
    await expect(panel.getByText("Stake recorded.")).toBeVisible();
    await expect(source.getByText("Red · 300 pts · 1.00×")).toBeVisible({ timeout: 10000 });
    const menu = await openSettings(viewer);
    await openGroup(menu, "Appearance");
    await menu.getByLabel("Show predictions").uncheck();
    await expect(panel).toHaveCount(0);
    await viewer.reload();
    await expect(
      (await openSettings(viewer)).getByRole("button", { name: /^Appearance/ }),
    ).toBeVisible();
    await openGroup(menu, "Appearance");
    await expect(menu.getByLabel("Show predictions")).not.toBeChecked();
    await menu.getByLabel("Show predictions").check();
    await viewer.keyboard.press("Escape");
    await expect(panel).toBeVisible();
    await expect(source.getByText(/Betting closed/)).toBeVisible({ timeout: 45000 });
    await page.getByRole("combobox", { name: "Winner" }).selectOption("1", { timeout: 10000 });
    await page.getByRole("button", { name: "Resolve prediction" }).click();
    await expect(page.getByText("Prediction resolved.")).toBeVisible();
    const chat = await page.context().newPage();
    await chat.goto(`${control.webUrl}/chat.html?broadcast=${channel}.hang`);
    const box = chat.getByPlaceholder("Send a message");
    await expect(box).toBeEnabled({ timeout: 10000 });
    await box.fill("/predict 90 300 Next round? | Yes | No");
    await box.press("Enter");
    await expect(panel.getByText("Next round?")).toBeVisible({ timeout: 15000 });
    await panel.getByLabel("Outcome").selectOption("2");
    await panel.getByLabel("Stake (").fill("300");
    await panel.getByRole("button", { name: "Stake points" }).click();
    await expect(source.getByText("No · 300 pts · 1.00×")).toBeVisible({ timeout: 10000 });
    await page.getByRole("button", { name: "Cancel and refund" }).click();
    await expect(page.getByText("Prediction cancelled. Stakes refunded.")).toBeVisible();
    await expect(source.getByText("Next round?")).toHaveCount(0);
  } finally {
    await viewer.close();
    await source.close();
  }
});
