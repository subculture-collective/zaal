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
  await expect(fan.locator("#log")).toContainText(`@${viewer} queued your link.`);
  await expect(fan.locator("#log .chat-badge.bot")).toHaveCount(1);
  await expect(fan.locator("#log")).not.toContainText("duplicate reply");
  await fan.close();
});
