import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

test("viewers suggest and vote once, and guests see the owner's decision", async ({
  page,
  browser,
}) => {
  const name = `ideas_${unique()}`;
  await signUpStreamer(page, name);
  const url = `${control.webUrl}/channel.html?name=${name.toLowerCase()}`;
  const viewer = await browser.newPage();
  await signUp(viewer, `fan_${unique()}`);
  await viewer.goto(url);
  await viewer.getByLabel("Suggest something").fill("Play the new map");
  await viewer.getByRole("button", { name: "Post suggestion" }).click();
  await viewer.getByRole("button", { name: "Vote", exact: true }).click();
  await expect(viewer.getByRole("button", { name: "Voted" })).toBeDisabled();
  await page.goto(url);
  const board = page.getByRole("region", { name: "Suggestions" });
  await expect(board).toContainText("1 vote");
  await board.getByLabel("Public note").fill("Next Tuesday");
  await board.getByRole("button", { name: "Save decision" }).click();
  await expect(board.getByText("planned Next Tuesday")).toBeVisible();
  const guest = await browser.newPage();
  await guest.goto(url);
  await expect(guest.getByText("planned Next Tuesday")).toBeVisible();
  await guest.close();
  await viewer.close();
});
