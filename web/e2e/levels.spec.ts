import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";

test("renaming a level updates badges in an open chat", async ({ page, browser }) => {
  const owner = `lv_${unique()}`;
  await signUp(page, owner, "streamer");
  const reader = await browser.newPage();
  const chat = `${control.webUrl}/chat.html?broadcast=${owner}.hang`;
  await reader.goto(chat);
  await page.goto(chat);
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("hello");
  await box.press("Enter");
  const badge = reader.locator(".chat-badge.level");
  await expect(badge).toHaveText("Newcomer");
  await page.goto(`${control.webUrl}/channel.html?name=${owner}`);
  await page.getByText("Channel levels", { exact: true }).click();
  await page.getByLabel("0 points", { exact: true }).fill("Rookie");
  await page.getByLabel("Show leaderboard").check();
  await page.getByText("Save levels").click();
  await expect(badge).toHaveText("Rookie");
  await expect(page.getByText("Lifetime points", { exact: true })).toBeVisible();
  await reader.close();
});
