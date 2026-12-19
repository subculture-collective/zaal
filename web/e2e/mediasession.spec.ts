// The system's media controls (media-session.ts): what a headset or the media panel is told, and
// that pressing its buttons drives the player on screen, in the miniature player too, and no
// player that is gone. Headless Chromium has no panel, so the page's handlers are kept and
// called as the panel would call them.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { expectPlaying } from "./player.ts";

type Handlers = Map<string, MediaSessionActionHandler>;
declare global {
  interface Window {
    mediaHandlers: Handlers;
  }
}

/** Keeps the handlers the page sets, and still hands them to the browser. */
function keepHandlers(page: Page): Promise<unknown> {
  return page.addInitScript(() => {
    const handlers: Handlers = new Map();
    window.mediaHandlers = handlers;
    const set = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
    navigator.mediaSession.setActionHandler = (action, handler) => {
      set(action, handler);
      if (handler) handlers.set(action, handler);
      else handlers.delete(action);
    };
  });
}

const media = (page: Page) =>
  page.evaluate(() => ({
    title: navigator.mediaSession.metadata?.title,
    artist: navigator.mediaSession.metadata?.artist,
    state: navigator.mediaSession.playbackState,
    actions: [...window.mediaHandlers.keys()].sort(),
  }));

const press = (page: Page, action: MediaSessionAction, details = {}) =>
  page.evaluate(([a, d]) => window.mediaHandlers.get(a)?.({ action: a, ...d }), [
    action,
    details,
  ] as const);

/** Follows a link inside the app, as a card on any page would. */
const follow = (page: Page, href: string) =>
  page.evaluate((to) => {
    const link = document.createElement("a");
    link.href = to;
    document.body.append(link);
    link.click();
    link.remove();
  }, href);

const nothing = { title: undefined, artist: undefined, state: "none", actions: [] };

test("live playback answers play and pause, in the miniature player too, until it closes", async ({
  page,
}) => {
  await keepHandlers(page);
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  const playing = {
    title: "Live on Zaal",
    artist: "test",
    state: "playing",
    actions: ["pause", "play"],
  };
  await expect.poll(() => media(page)).toEqual(playing);

  const status = page.locator("#status");
  await press(page, "pause");
  await expect(status).toHaveText(/· paused$/);
  await expect.poll(async () => (await media(page)).state).toBe("paused");
  await press(page, "play");
  await expect(status).toHaveText(/behind live$/);

  // The page's own button moves the system's state too.
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(async () => (await media(page)).state).toBe("paused");
  await page.getByRole("button", { name: "Play", exact: true }).click();

  await page.locator(".shell-nav").getByText("Browse").click();
  await expect(page).toHaveURL("/browse");
  await expect.poll(() => media(page)).toEqual(playing);
  await press(page, "pause");
  await expect.poll(async () => (await media(page)).state).toBe("paused");

  await page.getByRole("button", { name: "Close player" }).click();
  await expect.poll(() => media(page)).toEqual(nothing);
});

test("a mature recording says nothing until confirmed, then seeks within its bounds", async ({
  page,
}, testInfo) => {
  // Twenty seconds of video, served as the recording's playlist and segments.
  const dir = testInfo.outputPath("recording");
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
  await page.route("**/api/vods?*", (route) =>
    route.fulfill({
      json: {
        recordings: [
          {
            id: "r1",
            started_at: null,
            duration_ms: 20_000,
            playlist: "/test-recording/index.m3u8",
            title: "Last week",
          },
        ],
      },
    }),
  );
  await page.route("**/api/channels/msrec/info", (route) =>
    route.fulfill({
      json: {
        title: "Tonight",
        category: "",
        tags: [],
        language: "",
        mature: true,
        avatar_url: "",
        about: "",
        rules: "",
        rules_version: 0,
        links: [],
        panels: [],
      },
    }),
  );
  await keepHandlers(page);

  await page.goto("/?broadcast=msrec.hang&recording=r1");
  const gate = page.getByRole("region", { name: "Mature stream" });
  await expect(gate.getByRole("button", { name: "Start watching" })).toBeVisible();
  expect(await media(page)).toEqual(nothing);

  await gate.getByRole("button", { name: "Start watching" }).click();
  await expect
    .poll(() => media(page))
    .toEqual({
      title: "Last week",
      artist: "msrec",
      state: "playing",
      actions: ["pause", "play", "seekbackward", "seekforward", "seekto"],
    });

  const video = page.locator("#player video");
  const at = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await press(page, "pause");
  await expect.poll(async () => (await media(page)).state).toBe("paused");
  await press(page, "seekto", { seekTime: 1000 });
  await expect.poll(at).toBeGreaterThan(19);
  expect(await at()).toBeLessThanOrEqual(20.1);
  await press(page, "seekbackward", { seekOffset: 1000 });
  await expect.poll(at).toBe(0);
  await press(page, "seekforward");
  await expect.poll(at).toBe(10);

  // Another source replaces it: the live stream offers no seeking.
  await follow(page, "/?broadcast=test.hang");
  await expect
    .poll(() => media(page))
    .toEqual({
      title: "Live on Zaal",
      artist: "test",
      state: "playing",
      actions: ["pause", "play"],
    });
});

// A recorded live channel also has a seek bar, over a picture that is not a video element.
for (const browser of ["has no Media Session", "refuses its actions"]) {
  test(`the page's Play and Pause work on a recorded live channel when the browser ${browser}`, async ({
    page,
  }) => {
    await page.addInitScript((kind) => {
      if (kind === "has no Media Session") {
        Object.defineProperty(navigator, "mediaSession", { value: undefined });
      } else {
        navigator.mediaSession.setActionHandler = () => {
          throw new TypeError("not here");
        };
      }
    }, browser);
    const failures: Error[] = [];
    page.on("pageerror", (error) => failures.push(error));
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
    await page.route("**/api/vods?*", (route) =>
      route.fulfill({
        json: {
          recordings: [
            { id: "r1", started_at: null, duration_ms: 60_000, playlist: "/none", live: true },
          ],
        },
      }),
    );
    await page.goto("/?broadcast=test.hang");
    await expectPlaying(page, 1280, 720);
    await expect(page.getByRole("slider", { name: "Seek" })).toBeVisible();

    const status = page.locator("#status");
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(status).toHaveText(/· paused$/);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect(status).toHaveText(/behind live$/);
    expect(failures).toEqual([]);
  });
}
