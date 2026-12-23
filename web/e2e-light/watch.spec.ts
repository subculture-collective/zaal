// A past broadcast on the watch page: playback and the player's controls where the engine can
// decode it, and the message the viewer gets where it cannot.
import type { Page } from "@playwright/test";
import { expect, test } from "./api.ts";

const address = "/watch/alice/recordings/20260110T180000Z";

/** Whether this engine decodes what recordings hold, H.264 and AAC, through Media Source. */
function decodes(page: Page) {
  return page.evaluate(() => {
    const source = window.MediaSource;
    return (
      !!source?.isTypeSupported('video/mp4; codecs="avc1.42c01e"') &&
      source.isTypeSupported('audio/mp4; codecs="mp4a.40.2"')
    );
  });
}

test("plays a recording, and its controls work", async ({ page, browserName }, testInfo) => {
  // No other page first: WebKit reports requests that leaving it cancels as page errors.
  await page.goto(address);
  const supported = await decodes(page);
  // `playwright install --with-deps` brings the decoders, so CI must play it everywhere.
  if (process.env.CI) expect(supported, `${browserName} has no H.264 or AAC`).toBe(true);
  testInfo.annotations.push({
    type: "playback",
    description: supported ? "played" : "not supported here; checked the message",
  });
  if (!supported) {
    await expect(page.getByRole("alert")).toContainText("This recording cannot play.");
    return;
  }

  await expect(page).toHaveTitle(/Synth building, part one/);
  const video = page.locator("#player video");
  const read = <T>(of: (video: HTMLVideoElement) => T) => video.evaluate(of);
  await expect.poll(() => read((v) => v.currentTime)).toBeGreaterThan(0.5);
  expect(await read((v) => [v.videoWidth, v.videoHeight, v.muted])).toEqual([320, 180, true]);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("hello from the replay")).toBeVisible();

  const bar = page.getByRole("toolbar", { name: "Player controls" });
  await bar.getByRole("button", { name: "Pause" }).click();
  await expect(bar.getByRole("button", { name: "Play" })).toBeVisible();
  expect(await read((v) => v.paused)).toBe(true);

  const seek = bar.getByRole("slider", { name: "Seek" });
  await seek.fill("8");
  await expect.poll(() => read((v) => v.currentTime)).toBeCloseTo(8, 0);
  await expect(bar.locator(".player-time")).toHaveText("0:08 / 0:12");
  // The slider's own keys send `input` and `change` at once, which once seeked straight back.
  await seek.press("Home");
  await expect.poll(() => read((v) => v.currentTime)).toBeLessThan(0.5);
  await seek.press("End");
  await expect.poll(() => read((v) => v.currentTime)).toBeGreaterThan(11);
  await seek.fill("8");
  await expect.poll(() => read((v) => v.currentTime)).toBeCloseTo(8, 0);
  await expect(seek).toHaveValue("8");
  // Away and back before the video says that it moved: the second seek once got lost.
  await seek.evaluate((input: HTMLInputElement) => {
    // The prototype's setter, as the browser would: React watches the element's own.
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    for (const value of ["11", "8"]) {
      set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await expect.poll(() => read((v) => v.currentTime)).toBeCloseTo(8, 0);

  await bar.getByRole("button", { name: "Unmute" }).click();
  await expect(bar.getByRole("button", { name: "Mute" })).toBeVisible();
  await bar.getByRole("slider", { name: "Volume" }).fill("0.5");
  expect(await read((v) => [v.muted, v.volume])).toEqual([false, 0.5]);

  await bar.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("radio", { name: "1.5x" }).check();
  expect(await read((v) => v.playbackRate)).toBe(1.5);
  await bar.getByRole("button", { name: "Close settings" }).click();

  // The keys, with nothing focused: m mutes, the left arrow steps back and k plays.
  await page.locator("body").evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("m");
  expect(await read((v) => v.muted)).toBe(true);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => read((v) => v.currentTime)).toBeLessThan(7);
  await page.keyboard.press("k");
  await expect.poll(() => read((v) => v.paused)).toBe(false);
});

test("says so when the browser cannot play a recording", async ({ page }) => {
  // Takes both ways to HLS from any engine: Media Source for hls.js, and the browser's own.
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "MediaSource");
    Reflect.deleteProperty(window, "ManagedMediaSource");
    Reflect.deleteProperty(window, "WebKitMediaSource");
    HTMLMediaElement.prototype.canPlayType = () => "";
  });
  await page.goto(address);
  await expect(page.getByRole("alert")).toContainText("This recording cannot play.");
  await expect(page.getByRole("toolbar", { name: "Player controls" })).toBeVisible();
});
