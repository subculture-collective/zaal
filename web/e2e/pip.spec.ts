// Native picture in picture (pip.ts). Headless Chromium has the real API, so entry, exit and the
// window's events here are the browser's own; only refusal, a browser without the API and
// WebKit's presentation mode are made up. No window can be seen or clicked:
// document.exitPictureInPicture stands for its close button.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { expectPlaying } from "./player.ts";

declare global {
  interface Window {
    captured: MediaStreamTrack[];
    left: number;
  }
}

/** Keeps the tracks captured from any canvas, to see them stopped. */
function keepTracks(page: Page): Promise<unknown> {
  return page.addInitScript(() => {
    window.captured = [];
    const capture = HTMLCanvasElement.prototype.captureStream;
    HTMLCanvasElement.prototype.captureStream = function (rate) {
      const stream = capture.call(this, rate);
      window.captured.push(...stream.getTracks());
      return stream;
    };
  });
}

const floating = (page: Page) =>
  page.evaluate(() => {
    const element = document.pictureInPictureElement;
    return element ? (element.className || element.tagName.toLowerCase()).toString() : null;
  });

/** What a canvas left behind: live tracks, and videos made to float it. */
const leftovers = (page: Page) =>
  page.evaluate(() => ({
    tracks: window.captured.filter((track) => track.readyState === "live").length,
    videos: document.querySelectorAll(".player-pip-source").length,
  }));

const clean = { tracks: 0, videos: 0 };

const enter = (page: Page) => page.getByRole("button", { name: "Picture in picture", exact: true });
const leave = (page: Page) => page.getByRole("button", { name: "Leave picture in picture" });

/** Clicks a button in the bar, which fades while the pointer rests; focus brings it back. */
async function click(button: Locator) {
  await button.focus();
  await button.click();
}

/** Whether the live canvas draws a new picture within a second and a half. */
const moving = (page: Page) =>
  page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>("#player canvas");
    const first = canvas?.toDataURL();
    await new Promise((done) => setTimeout(done, 1_500));
    return canvas?.toDataURL() !== first;
  });

const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

/** Follows a link inside the app, as a card on any page would. */
const follow = (page: Page, href: string) =>
  page.evaluate((to) => {
    const link = document.createElement("a");
    link.href = to;
    document.body.append(link);
    link.click();
    link.remove();
  }, href);

/** Serves twenty seconds of video as recording r1 of `channel`. */
async function serveRecording(page: Page, dir: string, channel: string, mature = false) {
  execFileSync("mkdir", ["-p", dir]);
  execFileSync("ffmpeg", [
    ...["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30", "-t", "20"],
    ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "60"],
    ...["-hls_time", "2", "-hls_playlist_type", "vod", path.join(dir, "index.m3u8")],
  ]);
  await page.route("**/test-recording/*", async (route) => {
    const name = path.basename(new URL(route.request().url()).pathname);
    await route.fulfill({ body: await readFile(path.join(dir, name)) });
  });
  const recording = {
    id: "r1",
    started_at: null,
    duration_ms: 20_000,
    playlist: "/test-recording/index.m3u8",
  };
  await page.route("**/api/vods?*", (route) =>
    route.fulfill({ json: { recordings: [recording] } }),
  );
  const info = { title: "", category: "", tags: [], language: "", avatar_url: "", about: "" };
  await page.route(`**/api/channels/${channel}/info`, (route) =>
    route.fulfill({
      json: { ...info, mature, rules: "", rules_version: 0, links: [], panels: [] },
    }),
  );
}

test("a live canvas floats, keeps drawing out of sight, and follows the browser's exit", async ({
  page,
}) => {
  const failures: Error[] = [];
  page.on("pageerror", (error) => failures.push(error));
  await keepTracks(page);
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  // With nothing floating, the engine stops drawing when the tab is hidden.
  await setHidden(page, true);
  await expect.poll(() => moving(page)).toBe(false);
  await setHidden(page, false);
  await expect.poll(() => moving(page)).toBe(true);

  await click(enter(page));
  await expect(leave(page)).toBeVisible();
  expect(await floating(page)).toBe("player-pip-source");
  expect(await leftovers(page)).toEqual({ tracks: 1, videos: 1 });
  const proxy = page.locator(".player-pip-source");
  await expect(proxy).toHaveJSProperty("muted", true);
  await expect(proxy).toHaveJSProperty("videoWidth", 1280);

  // Floating, it goes on drawing in a hidden tab.
  await setHidden(page, true);
  expect(await moving(page)).toBe(true);

  // The window's own close button, as far as the page can tell.
  await page.evaluate(() => document.exitPictureInPicture());
  await expect(enter(page)).toBeVisible();
  expect(await leftovers(page)).toEqual(clean);
  await expect.poll(() => moving(page)).toBe(false);
  await setHidden(page, false);
  await expect.poll(() => moving(page)).toBe(true);
  // Closing the window leaves the live picture playing.
  await expect(page.locator("#status")).toHaveText(/behind live$/);

  // The i key goes both ways.
  await page.keyboard.press("i");
  await expect(leave(page)).toBeVisible();
  await page.keyboard.press("i");
  await expect(enter(page)).toBeVisible();
  expect(await floating(page)).toBeNull();
  expect(await leftovers(page)).toEqual(clean);
  expect(failures).toEqual([]);
});

test("a paused live picture floats, and the system's controls still drive it", async ({ page }) => {
  await page.addInitScript(() => {
    const handlers = new Map<string, MediaSessionActionHandler>();
    Object.assign(window, { mediaHandlers: handlers });
    navigator.mediaSession.setActionHandler = (action, handler) => {
      if (handler) handlers.set(action, handler);
      else handlers.delete(action);
    };
  });
  const press = (action: MediaSessionAction) =>
    page.evaluate((a) => window.mediaHandlers.get(a)?.({ action: a }), action);
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  const status = page.locator("#status");
  await press("pause");
  await expect(status).toHaveText(/· paused$/);
  // A still canvas gives its capture no frame unless it is painted again.
  await click(enter(page));
  await expect(leave(page)).toBeVisible();
  await press("play");
  await expect(status).toHaveText(/behind live$/);
  await press("pause");
  await expect(status).toHaveText(/· paused$/);
  expect(await floating(page)).toBe("player-pip-source");
});

test("the miniature player keeps the window, and closing it leaves", async ({ page }) => {
  await keepTracks(page);
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  await click(enter(page));
  await expect(leave(page)).toBeVisible();
  await page.locator(".shell-nav").getByText("Browse").click();
  await expect(page).toHaveURL("/browse");
  expect(await floating(page)).toBe("player-pip-source");
  expect(await moving(page)).toBe(true);

  await page.getByRole("button", { name: "Close player" }).click();
  await expect.poll(() => floating(page)).toBeNull();
  await expect.poll(() => leftovers(page)).toEqual(clean);
});

test("a refused request says so briefly and leaves nothing behind", async ({ page }) => {
  const failures: Error[] = [];
  page.on("pageerror", (error) => failures.push(error));
  await keepTracks(page);
  await page.addInitScript(() => {
    HTMLVideoElement.prototype.requestPictureInPicture = () =>
      Promise.reject(new DOMException("not now", "NotAllowedError"));
  });
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  await click(enter(page));
  const notice = page.getByRole("alert");
  await expect(notice).toHaveText("Your browser did not allow picture in picture.");
  await expect(enter(page)).toBeVisible();
  expect(await leftovers(page)).toEqual(clean);
  await expect(notice).toBeHidden({ timeout: 10_000 });
  await expect(page.locator("#status")).toHaveText(/behind live$/);
  expect(failures).toEqual([]);
});

test("a browser without picture in picture is offered neither the button nor the key", async ({
  page,
}) => {
  const failures: Error[] = [];
  page.on("pageerror", (error) => failures.push(error));
  await keepTracks(page);
  await page.addInitScript(() => {
    Object.defineProperty(document, "pictureInPictureEnabled", { get: () => false });
  });
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  await expect(page.getByRole("button", { name: "Full screen" })).toBeVisible();
  await expect(enter(page)).toHaveCount(0);
  await page.keyboard.press("i");
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog.getByRole("row", { name: /^Full screen/ })).toBeVisible();
  await expect(dialog.getByRole("row", { name: /^Picture in picture/ })).toHaveCount(0);
  expect(await page.evaluate(() => window.captured.length)).toBe(0);
  expect(failures).toEqual([]);
});

test("a mature recording floats only once confirmed, and another source leaves", async ({
  page,
}, testInfo) => {
  await serveRecording(page, testInfo.outputPath("recording"), "piprec", true);
  await page.goto("/?broadcast=piprec.hang&recording=r1");
  const gate = page.getByRole("region", { name: "Mature stream" });
  await expect(gate.getByRole("button", { name: "Start watching" })).toBeVisible();
  await expect(enter(page)).toHaveCount(0);
  await page.keyboard.press("i");
  await expect(page.locator("video")).toHaveCount(0);

  await gate.getByRole("button", { name: "Start watching" }).click();
  await click(enter(page));
  await expect(leave(page)).toBeVisible();
  // The recording's own video, with its sound where it was: no second one is made.
  expect(await floating(page)).toBe("video");
  await expect(page.locator("video")).toHaveCount(1);
  await click(leave(page));
  await expect(enter(page)).toBeVisible();

  // The browser's own control floats it too, and the button follows.
  const video = page.locator("#player video");
  await video.evaluate((v: HTMLVideoElement) => v.requestPictureInPicture());
  await expect(leave(page)).toBeVisible();
  await page.evaluate(() => document.exitPictureInPicture());
  await expect(enter(page)).toBeVisible();

  await click(enter(page));
  await expect(leave(page)).toBeVisible();
  await video.evaluate((v) => {
    window.left = 0;
    v.addEventListener("leavepictureinpicture", () => window.left++);
  });
  await follow(page, "/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  await expect.poll(() => page.evaluate(() => window.left)).toBe(1);
  expect(await floating(page)).toBeNull();
  await expect(enter(page)).toBeVisible();
});

// No browser here has only WebKit's presentation mode, so it is made up: the mode is a property
// on the video, and setting it sends WebKit's event.
test("Safari's presentation mode floats a recording where the standard API is missing", async ({
  page,
}, testInfo) => {
  await serveRecording(page, testInfo.outputPath("recording"), "pipkit");
  await page.addInitScript(() => {
    Object.defineProperty(document, "pictureInPictureEnabled", { get: () => false });
    Object.assign(HTMLVideoElement.prototype, {
      webkitPresentationMode: "inline",
      webkitSupportsPresentationMode: () => true,
      webkitSetPresentationMode(this: HTMLVideoElement, mode: string) {
        Object.defineProperty(this, "webkitPresentationMode", { configurable: true, value: mode });
        this.dispatchEvent(new Event("webkitpresentationmodechanged"));
      },
    });
  });
  await page.goto("/?broadcast=pipkit.hang&recording=r1");
  const video = page.locator("#player video");
  const mode = () => video.evaluate((v) => Reflect.get(v, "webkitPresentationMode"));
  const set = (to: string) =>
    video.evaluate((v, m) => Reflect.get(v, "webkitSetPresentationMode").call(v, m), to);

  await click(enter(page));
  await expect(leave(page)).toBeVisible();
  expect(await mode()).toBe("picture-in-picture");
  await click(leave(page));
  await expect(enter(page)).toBeVisible();
  expect(await mode()).toBe("inline");

  // Safari's own control, both ways.
  await set("picture-in-picture");
  await expect(leave(page)).toBeVisible();
  await set("inline");
  await expect(enter(page)).toBeVisible();
});

test("rewinding a floating live stream leaves the window", async ({ page }, testInfo) => {
  await serveRecording(page, testInfo.outputPath("recording"), "test");
  // The same recording, still growing, on a channel the directory lists.
  await page.route("**/api/vods?*", (route) =>
    route.fulfill({
      json: {
        recordings: [
          {
            id: "r1",
            started_at: null,
            duration_ms: 20_000,
            playlist: "/test-recording/index.m3u8",
            live: true,
          },
        ],
      },
    }),
  );
  await page.route("**/api/directory", (route) =>
    route.fulfill({
      json: {
        channels: [
          {
            name: "test",
            broadcast: "test.hang",
            viewers: 1,
            title: "",
            category: "",
            tags: [],
            language: "",
            mature: false,
          },
        ],
      },
    }),
  );
  await keepTracks(page);
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  await expect(page.getByRole("slider", { name: "Seek" })).toBeVisible();
  await click(enter(page));
  await expect(leave(page)).toBeVisible();
  await page.keyboard.press("j");
  await expect(page.locator("#player video")).toBeVisible();
  await expect.poll(() => floating(page)).toBeNull();
  await expect.poll(() => leftovers(page)).toEqual(clean);
  // The recording's picture can float in its turn.
  await click(enter(page));
  await expect(leave(page)).toBeVisible();
  expect(await floating(page)).toBe("video");
});
