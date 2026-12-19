import { expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";

async function send(page: Page, text: string) {
  const box = page.getByLabel("Message", { exact: true });
  await box.fill(text);
  await box.press("Enter");
}

test("desk giveaway admits one entry per account and announces each recorded draw", async ({
  page,
  browser,
}) => {
  const owner = `host_${unique()}`;
  const first = `one_${unique()}`;
  const second = `two_${unique()}`;
  await signUp(page, owner, "streamer");
  const alice = await browser.newPage();
  const bob = await browser.newPage();
  for (const [viewer, name] of [
    [alice, first],
    [bob, second],
  ] as const) {
    await signUp(viewer, name);
    await viewer.goto(`${control.webUrl}/chat.html?broadcast=${owner}.hang`);
    await expect(viewer.locator("#status")).toContainText("joined");
  }
  await page.goto(`${control.webUrl}/desk#polls`);
  await expect(
    page.getByText("The streamer provides every prize. Entry never needs money."),
  ).toBeVisible();
  await page.getByLabel("Prize description").fill("Concert tickets");
  await page.getByLabel("Giveaway duration in seconds").fill("15");
  await page.getByRole("button", { name: "Start giveaway" }).click();
  await expect(alice.getByText("Giveaway · Concert tickets")).toBeVisible();
  await send(alice, "!enter");
  await expect(alice.locator("#log")).toContainText(`@${first} You entered the giveaway.`);
  await bob.getByRole("button", { name: "Enter giveaway" }).click();
  await send(bob, "!enter");
  await expect(bob.locator("#log")).toContainText("You already entered");
  await expect(page.getByText(/2 entered · 1 to win/)).toBeVisible();
  const winners = alice.locator("#log li").filter({ hasText: /Giveaway Concert tickets · draw/ });
  await expect(winners).toHaveCount(1, { timeout: 20000 });
  await page.getByRole("button", { name: "Reroll from remaining entries" }).click();
  await expect(winners).toHaveCount(2);
  await expect(winners.locator(".chat-badge.bot")).toHaveCount(2);
  const names = (await winners.allTextContents()).join(" ");
  expect(names).toContain(`@${first}`);
  expect(names).toContain(`@${second}`);
  await page.reload();
  await expect(page.getByText("Seed and time")).toHaveCount(2);
  const seeds = await page
    .locator("details code")
    .filter({ hasText: /^[a-f0-9]{64}$/ })
    .allTextContents();
  expect(new Set(seeds).size).toBe(2);
  await alice.close();
  await bob.close();
});

test("paid keyword refuses an unfunded account then spends once", async ({ page, browser }) => {
  const owner = `host_${unique()}`;
  const viewer = await browser.newPage();
  await signUp(page, owner, "streamer");
  await signUp(viewer, `fan_${unique()}`);
  const api = `${control.webUrl}/api/channels/${owner}`;
  await page.goto(`${control.webUrl}/desk#polls`);
  await page.getByLabel("Prize description").fill("Shirt");
  await page.getByLabel("Entry keyword").fill("!ticket");
  await page.getByLabel("Channel points per entry").fill("100");
  await page.getByRole("button", { name: "Start giveaway" }).click();
  await expect(page.getByText("!ticket 100")).toBeVisible();
  await viewer.goto(`${control.webUrl}/chat.html?broadcast=${owner}.hang`);
  await expect(viewer.locator("#status")).toContainText("joined");
  await send(viewer, "!ticket");
  await expect(viewer.locator("#log")).toContainText("Use !ticket 100");
  await send(viewer, "!ticket 100");
  await expect(viewer.locator("#log")).toContainText("insufficient channel points");
  expect((await viewer.request.put(`${api}/follow`)).status()).toBe(204);
  await send(viewer, "!ticket 100");
  await expect(viewer.locator("#log")).toContainText("You entered the giveaway.");
  await expect
    .poll(async () => (await (await viewer.request.get(`${api}/points`)).json()).balance)
    .toBe(200);
  await viewer.close();
});
