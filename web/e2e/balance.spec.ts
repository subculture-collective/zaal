import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";

test("points follow the signed-in viewer across chat and the channel", async ({
  page,
  browser,
}) => {
  const owner = `points_${unique()}`;
  const viewer = `viewer_${unique()}`;
  const desk = await browser.newPage();
  await signUp(desk, owner, "streamer");
  const api = `${control.webUrl}/api/channels/${owner}`;
  expect((await page.request.get(`${api}/points`)).status()).toBe(401);
  await signUp(page, viewer);
  await page.goto(`${control.webUrl}/chat.html?broadcast=${owner}.hang`);
  const balance = page.getByTitle("Your channel points");
  await expect(balance).toHaveText("0 points");
  expect((await page.request.put(`${api}/follow`)).status()).toBe(204);
  await expect(balance).toHaveText("300 points", { timeout: 12000 });
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("!points");
  await box.press("Enter");
  await expect(
    page.locator("#log li").filter({ hasText: `@${viewer} you have 300 channel points.` }),
  ).toHaveCount(1);
  await expect(page.locator("#log .chat-badge.bot")).toHaveCount(1);
  await page.goto(`${control.webUrl}/channel.html?name=${owner}`);
  await expect(balance).toHaveText("300 points");
  await desk.goto(page.url());
  await expect(desk.getByTitle("Your channel points")).toHaveText("0 points");
  await desk.close();
});
