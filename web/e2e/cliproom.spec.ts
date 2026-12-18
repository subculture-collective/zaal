import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

test("a streamer renames !clip and a submission gets one bot response", async ({
  page,
  browser,
}) => {
  const name = `room_${unique()}`;
  await signUpStreamer(page, name);
  await page.getByLabel("Clip room command").fill("show");
  await page.getByLabel("Command replies").fill("show duplicate reply");
  await page.getByRole("button", { name: "Save chat commands" }).click();
  await expect(page.getByText("Chat commands saved.")).toBeVisible();
  const fan = await browser.newPage();
  const viewer = `fan_${unique()}`;
  await signUp(fan, viewer);
  await fan.goto(`${control.webUrl}/chat.html?broadcast=${name}.hang`);
  const box = fan.getByLabel("Message", { exact: true });
  for (const command of ["!clip", "!show"]) {
    await box.fill(`${command} https://youtu.be/abcdefghijk`);
    await box.press("Enter");
  }
  await expect(fan.locator("#log")).toContainText(`@${viewer} the clip room is closed.`);
  await expect(fan.locator("#log .chat-badge.bot")).toHaveCount(1);
  await expect(fan.locator("#log")).not.toContainText("duplicate reply");
  await page.goto(`${control.webUrl}/desk.html`);
  await page.getByLabel("Clip approval").selectOption("auto");
  const end = new Date(Date.now() + 3600000);
  const localEnd = new Date(end.getTime() - end.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  await page.getByLabel("End time (optional, local)").fill(localEnd);
  await page.getByRole("button", { name: "Open room" }).click();
  await expect(page.getByText(/^Open until /)).toBeVisible();
  await box.fill("!show https://youtu.be/abcdefghijk");
  await box.press("Enter");
  await expect(fan.locator("#log")).toContainText(`@${viewer} queued your link.`);
  await expect(fan.locator("#log .chat-badge.bot")).toHaveCount(2);
  await page.getByRole("button", { name: "Close room" }).click();
  await expect(page.getByText("Submissions closed.")).toBeVisible();
  await fan.close();
});

test("only the owner controls the window in chat, even when the clip command is room", async ({
  page,
  browser,
}) => {
  const name = `room_${unique()}`;
  await signUpStreamer(page, name);
  await page.getByLabel("Clip room command").fill("room");
  await page.getByRole("button", { name: "Save chat commands" }).click();
  await expect(page.getByText("Chat commands saved.")).toBeVisible();
  const fan = await browser.newPage();
  await signUp(fan, `fan_${unique()}`);
  const chat = `${control.webUrl}/chat.html?broadcast=${name}.hang`;
  await page.goto(chat);
  await fan.goto(chat);
  const owner = page.getByLabel("Message", { exact: true });
  const viewer = fan.getByLabel("Message", { exact: true });
  await viewer.fill("!room open");
  await viewer.press("Enter");
  await expect(fan.locator("#log")).toContainText("only the channel owner");
  await owner.fill("!room open 5m auto");
  await owner.press("Enter");
  await expect(page.locator("#log")).toContainText("clip room open.");
  await viewer.fill("!room https://youtu.be/abcdefghijk");
  await viewer.press("Enter");
  await expect(fan.locator("#log")).toContainText("queued your link.");
  await owner.fill("!room close");
  await owner.press("Enter");
  await expect(page.locator("#log")).toContainText("clip room closed.");
  await owner.fill("!room open 4s");
  await owner.press("Enter");
  await expect(page.locator("#log li").filter({ hasText: "clip room open." })).toHaveCount(2);
  await page.goto(`${control.webUrl}/desk.html`);
  await expect(page.getByText(/^Open until /)).toBeVisible();
  await expect(page.getByText("Submissions closed.")).toBeVisible({ timeout: 10000 });
  await viewer.fill("!room https://clips.twitch.tv/Expired");
  await viewer.press("Enter");
  await expect(fan.locator("#log")).toContainText("the clip room is closed.");
  await expect(page.getByLabel("Clip approval")).toHaveValue("auto");
  await fan.close();
});
