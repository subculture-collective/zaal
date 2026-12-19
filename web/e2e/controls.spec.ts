// The control bar over the picture (#163): labelled buttons, clicking the picture, the
// keyboard, the bar fading while the pointer rests, picture in picture and full screen.
import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { checkPhoneControls } from "./player.ts";
import { control } from "./stack.ts";

test("the bar's controls, the picture and the keyboard drive the player", async ({ page }) => {
  await page.goto("/?broadcast=test.hang");
  const status = page.locator("#status");
  const bar = page.getByRole("toolbar", { name: "Player controls" });
  const live = page.locator(".player-live");
  await expect(status).toHaveText(/behind live$/, { timeout: 30_000 });
  await expect(live).toHaveAttribute("data-live", "true");

  // Clicking the picture pauses and plays.
  await page.locator("#player").click();
  await expect(status).toHaveText(/· paused$/);
  await expect(bar.getByRole("button", { name: "Play" })).toBeVisible();
  await expect(live).not.toHaveAttribute("data-live");
  await page.keyboard.press("k");
  await expect(status).toHaveText(/behind live$/);
  await page.keyboard.press(" ");
  await expect(status).toHaveText(/· paused$/);
  await bar.getByRole("button", { name: "Play" }).click();
  await expect(status).toHaveText(/behind live$/);

  // m mutes and unmutes; the arrows move the volume.
  const volume = bar.getByRole("slider", { name: "Volume" });
  await expect(volume).toHaveValue("0");
  await page.keyboard.press("m");
  await expect(bar.getByRole("button", { name: "Mute" })).toBeVisible();
  await expect(volume).toHaveValue("1");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(volume).toHaveValue("0.9");
  await page.keyboard.press("ArrowUp");
  await expect(volume).toHaveValue("0.95");
  await page.keyboard.press("m");
  await expect(bar.getByRole("button", { name: "Unmute" })).toBeVisible();

  // Every control in the bar has a name.
  for (const button of await bar.getByRole("button").all()) {
    await expect(button).toHaveAccessibleName(/\S/);
  }
});

test("signed out, the bar's Clip says to sign in, and Alt+X does nothing", async ({ page }) => {
  await page.goto("/?broadcast=test.hang");
  await expect(page.locator("#status")).toHaveText(/behind live$/, { timeout: 30_000 });
  const bar = page.getByRole("toolbar", { name: "Player controls" });
  const signIn = bar.getByRole("link", { name: "Sign in to clip" });
  await expect(signIn).toBeVisible();
  await expect(signIn).toHaveAttribute("href", "/account.html");
  await page.keyboard.press("Alt+KeyX");
  await expect(page.locator("#clip-result")).toBeEmpty();
  // The player keeps its other keys and the page stays where it was.
  await page.keyboard.press("k");
  await expect(page.locator("#status")).toHaveText(/· paused$/);
  await expect(page).not.toHaveURL(/account/);
});

test("typing in chat does not drive the player", async ({ page }) => {
  await page.goto("/?broadcast=test.hang");
  const status = page.locator("#status");
  await expect(status).toHaveText(/behind live$/, { timeout: 30_000 });
  // A guest's chat has no box, so type into one made for the test.
  await page.evaluate(() => {
    const field = document.createElement("input");
    field.id = "typing";
    document.body.append(field);
  });
  await page.locator("#typing").pressSequentially("k m f");
  await expect(status).toHaveText(/behind live$/);
  await expect(page.getByRole("button", { name: "Unmute" })).toBeVisible();
});

test("the bar fades while the pointer rests and the stream plays", async ({ page }) => {
  await page.goto("/?broadcast=test.hang");
  await expect(page.locator("#status")).toHaveText(/behind live$/, { timeout: 30_000 });
  const frame = page.locator(".player-frame");
  await page.locator("#player").hover();
  await expect(frame).not.toHaveAttribute("data-idle");
  await expect(frame).toHaveAttribute("data-idle", "true", { timeout: 5_000 });
  await page.mouse.move(20, 20);
  await page.locator("#player").hover({ position: { x: 30, y: 30 } });
  await expect(frame).not.toHaveAttribute("data-idle");
  // Paused, the bar stays.
  await page.keyboard.press("k");
  await page.waitForTimeout(3_500);
  await expect(frame).not.toHaveAttribute("data-idle");
});

test("touch taps show controls and double taps seek", async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 360, height: 800 },
  });
  const page = await context.newPage();
  await page.goto("/?broadcast=test.hang");
  await expect(page.locator("#status")).toHaveText(/behind live$/, { timeout: 30_000 });
  const frame = page.locator(".player-frame");
  await page.locator("#player").tap();
  await expect(frame).not.toHaveAttribute("data-idle");
  // Above the bar, which covers the bottom of a phone's picture.
  await page.locator("#player").tap({ position: { x: 40, y: 60 } });
  await page.waitForTimeout(150);
  await page.locator("#player").tap({ position: { x: 40, y: 60 } });
  await expect(page.getByRole("toolbar", { name: "Player controls" })).toBeVisible();
  await checkPhoneControls(page);
  await context.close();
});

test("full screen and picture in picture", async ({ page }) => {
  await page.goto("/?broadcast=test.hang");
  await expect(page.locator("#status")).toHaveText(/behind live$/, { timeout: 30_000 });
  const bar = page.getByRole("toolbar", { name: "Player controls" });

  await bar.getByRole("button", { name: "Full screen" }).click();
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement?.className))
    .toBe("player-frame");
  await page.keyboard.press("f");
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();

  await bar.getByRole("button", { name: "Picture in picture" }).click();
  await expect(bar.getByRole("button", { name: "Leave picture in picture" })).toBeVisible();
  expect(await page.evaluate(() => document.pictureInPictureElement?.tagName)).toBe("VIDEO");
  await page.keyboard.press("i");
  await expect(bar.getByRole("button", { name: "Picture in picture" })).toBeVisible();
});

test("keys pressed in the chat's picker leave the player alone", async ({ page }) => {
  await signUp(page, `viewer_${unique()}`);
  await page.goto(`${control.webUrl}/?broadcast=test.hang`);
  await expect(page.locator("#status")).toHaveText(/behind live$/, { timeout: 30_000 });
  await page.keyboard.press("m");
  const bar = page.getByRole("toolbar", { name: "Player controls" });
  const volume = bar.getByRole("slider", { name: "Volume" });
  await expect(volume).toHaveValue("1");
  await page.getByRole("button", { name: "Emoji and emotes" }).click();
  const picker = page.getByRole("dialog", { name: "Emoji and emotes" });
  await expect(picker.locator(".chat-pick").first()).toBeVisible();
  for (let n = 0; n < 3; n++) await page.keyboard.press("ArrowDown");
  await expect(picker.locator(".chat-pick:focus")).toHaveCount(1);
  await page.keyboard.press("m");
  await expect(volume).toHaveValue("1");
});

// The Keyboard shortcuts dialog (#414): the rows come from player-keys.ts, which the key handler
// reads too.
test("? opens the shortcuts dialog, Escape closes it, and the player's keys wait while it is open", async ({
  page,
}) => {
  await page.goto("/?broadcast=test.hang");
  const status = page.locator("#status");
  await expect(status).toHaveText(/behind live$/, { timeout: 30_000 });
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeHidden();

  await page.keyboard.press("Shift+Slash");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Keyboard shortcuts" })).toBeVisible();
  // A live channel: the keys that work there, with Clip, which a signed-out viewer sees too.
  const row = (name: RegExp) => dialog.getByRole("row", { name });
  await expect(row(/^Play or pause k or Space/)).toBeVisible();
  await expect(row(/^Mute or unmute m/)).toBeVisible();
  await expect(row(/^Volume up ↑/)).toBeVisible();
  await expect(row(/^Volume down ↓/)).toBeVisible();
  await expect(row(/^Full screen f/)).toBeVisible();
  await expect(row(/^Theater mode t/)).toBeVisible();
  await expect(row(/^Make a clip.* Alt\+X/)).toBeVisible();
  await expect(row(/^Show this list \?/)).toBeVisible();
  await expect(dialog.locator("kbd", { hasText: "Alt+X" })).toHaveCount(1);

  // The dialog has the keys: k neither pauses nor plays, and m does not mute.
  await page.keyboard.press("k");
  await page.keyboard.press("m");
  await expect(status).toHaveText(/behind live$/);
  await expect(page.getByRole("button", { name: "Unmute" })).toBeVisible();
  await expect(dialog).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // Focus is not left in the closed dialog, and the keys work again.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest("dialog") ?? null))
    .toBeNull();
  await page.keyboard.press("k");
  await expect(status).toHaveText(/· paused$/);

  // The close button closes it too.
  await page.keyboard.press("?");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

test("the settings menu's Keyboard shortcuts item opens the dialog, and focus goes back to the menu button", async ({
  page,
}) => {
  await page.goto("/?broadcast=test.hang");
  await expect(page.locator("#status")).toHaveText(/behind live$/, { timeout: 30_000 });
  const bar = page.getByRole("toolbar", { name: "Player controls" });
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });

  await bar.getByRole("button", { name: "Settings" }).click();
  await page
    .getByRole("menu", { name: "Player settings" })
    .getByRole("button", {
      name: /^Keyboard shortcuts/,
    })
    .click();
  await expect(dialog).toBeVisible();
  // The menu is out of the way.
  await expect(page.getByRole("menu", { name: "Player settings" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(bar.getByRole("button", { name: "Settings" })).toBeFocused();
});

test("? with the focus on a button opens the dialog and the focus goes back to that button", async ({
  page,
}) => {
  await page.goto("/?broadcast=test.hang");
  await expect(page.locator("#status")).toHaveText(/behind live$/, { timeout: 30_000 });
  const mute = page.getByRole("toolbar", { name: "Player controls" }).getByRole("button", {
    name: "Mute",
  });
  await mute.focus();
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(mute).toBeFocused();
});

test("? in the chat box types a question mark and opens nothing", async ({ page }) => {
  await signUp(page, `viewer_${unique()}`);
  await page.goto(`${control.webUrl}/?broadcast=test.hang`);
  const status = page.locator("#status");
  await expect(status).toHaveText(/behind live$/, { timeout: 30_000 });
  const box = page.getByLabel("Message", { exact: true });
  await box.focus();
  await page.keyboard.type("what?");
  await expect(box).toHaveValue("what?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeHidden();
  await expect(status).toHaveText(/behind live$/);
});

test("the dialog shows over the picture in full screen and in theater mode", async ({ page }) => {
  await page.goto("/?broadcast=test.hang");
  await expect(page.locator("#status")).toHaveText(/behind live$/, { timeout: 30_000 });
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  // What the viewer sees at the dialog's centre: the dialog itself, not what is behind it.
  const onTop = () =>
    dialog.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return top !== null && element.contains(top);
    });

  await page.keyboard.press("t");
  await expect(page.locator(".watch")).toHaveAttribute("data-theater", "true");
  await page.keyboard.press("?");
  await expect(dialog).toBeVisible();
  expect(await onTop()).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("t");
  await expect(page.locator(".watch")).not.toHaveAttribute("data-theater");

  // The keys work at once after the dialog closes.
  await page.keyboard.press("f");
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement?.className))
    .toBe("player-frame");
  await page.keyboard.press("?");
  await expect(dialog).toBeVisible();
  // It is inside the full-screen element, so full screen shows it.
  expect(await dialog.evaluate((element) => document.fullscreenElement?.contains(element))).toBe(
    true,
  );
  expect(await onTop()).toBe(true);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  // Full screen stays, and the keys work: f leaves it.
  expect(await page.evaluate(() => document.fullscreenElement?.className)).toBe("player-frame");
  await page.keyboard.press("f");
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
});
