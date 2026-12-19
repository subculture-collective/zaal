// Clips end to end: a viewer clips the last 30 s (up to 60 s through the API) of a live stream with the wall clock burned
// in, and after it ends a stretch of its recording; each clip has its own page, which plays it
// in hls.js from byte ranges of the recorded segments, starting and ending where it should.
import type { ChildProcess } from "node:child_process";
import { expect, type Page, request, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { type burnedClock, sinceBurned } from "./burned.ts";
import { expectPlaying } from "./player.ts";
import { publishBarcode, record, stop, stopAll } from "./recording.ts";
import { control } from "./stack.ts";

const children: ChildProcess[] = [];
test.use({ permissions: ["clipboard-read", "clipboard-write"] });
test.afterEach(() => stopAll(children));
// Logs what the player does to its MediaSource, for a clip that does not play to its end.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const log: string[] = [];
    const sources: [string, SourceBuffer][] = [];
    const w = window as unknown as {
      mse: { log: string[]; sources: typeof sources };
      hlsTest: { debug: object; log: string[] };
    };
    w.mse = { log, sources };
    // hls.js's own log, which the clip page passes to it under test.
    const hlsLog: string[] = [];
    const keep =
      (level: string) =>
      (...args: unknown[]) => {
        hlsLog.push(`${performance.now().toFixed(0)} ${level} ${args.map(String).join(" ")}`);
        if (hlsLog.length > 3000) hlsLog.splice(0, 1000);
      };
    w.hlsTest = {
      debug: {
        trace: keep("trace"),
        debug: keep("debug"),
        log: keep("log"),
        info: keep("info"),
        warn: keep("warn"),
        error: keep("error"),
      },
      log: hlsLog,
    };
    const at = () =>
      (document.querySelector("video") as HTMLVideoElement | null)?.currentTime.toFixed(3);
    const add = MediaSource.prototype.addSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (this: MediaSource, type: string) {
      const buffer = add.call(this, type);
      sources.push([type.split("/")[0], buffer]);
      return buffer;
    };
    const append = SourceBuffer.prototype.appendBuffer;
    SourceBuffer.prototype.appendBuffer = function (this: SourceBuffer, data: BufferSource) {
      const kind = sources.find(([, b]) => b === this)?.[0];
      log.push(
        `${at()} append ${kind} ${data.byteLength} B at offset ${this.timestampOffset.toFixed(3)}`,
      );
      return append.call(this, data);
    };
    const end = MediaSource.prototype.endOfStream;
    MediaSource.prototype.endOfStream = function (this: MediaSource, error?: EndOfStreamError) {
      log.push(`${at()} endOfStream`);
      return end.call(this, error);
    };
  });
});

interface Clip {
  id: string;
  started_at: string;
  duration_ms: number;
  playlist: string;
  page: string;
  views: number;
  by: string;
  title?: string;
}

test("a viewer clips a live stream and its recording, and each clip plays from its own link", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const run = unique();
  const stream = `clip${run}.hang`;
  const recorder = record(stream, children);
  const publisher = publishBarcode(stream, children);
  await expect.poll(recorder.started, { timeout: 30_000, message: recorder.log() }).toBe(true);

  // Signed out, the player's bar says to sign in to clip, and Alt+X makes no clip.
  await page.goto(`${control.webUrl}/?broadcast=${stream}`);
  await expectPlaying(page, 1280, 720);
  await expect(page.getByRole("button", { name: /^Clip/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sign in to clip" })).toBeVisible();
  await page.keyboard.press("Alt+KeyX");
  await expect(page.locator("#clip-result")).toBeEmpty();

  await signUp(page, `clip_${run}`);
  await page.goto(`${control.webUrl}/?broadcast=${stream}`);
  await expectPlaying(page, 1280, 720);
  // More than 30 s recorded.
  await page.waitForTimeout(36_000);
  const clickedAt = Date.now();
  await clipFromBar(page, "Clip the last 30 s");
  await saveDraft(page);
  const live = await followClip(page);
  expect(live.title).toBe("Opening play");
  console.log(`clip: live clip of ${live.duration_ms} ms from ${live.started_at}`);
  // 30 s, from the keyframe at or before its start.
  expect(live.duration_ms).toBeGreaterThanOrEqual(29_500);
  expect(live.duration_ms).toBeLessThan(31_500);
  const live_ = await playThrough(page, live);
  // It ends at the frame the viewer saw, a little behind live, or up to a second after it, at
  // the end of that frame's group.
  const behind = sinceBurned(clickedAt, live_.last);
  console.log(`clip: the live clip ends ${behind} ms before the click`);
  expect(behind).toBeGreaterThan(-1_000);
  expect(behind).toBeLessThan(3_000);

  // After the broadcast, a stretch of its recording.
  publisher.kill("SIGINT");
  let recording: { id: string; started_at: string } | undefined;
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/vods?broadcast=${stream}`);
        [recording] = response.ok() ? (await response.json()).recordings : [];
        return recording !== undefined;
      },
      { timeout: 60_000, intervals: [1_000], message: recorder.log() },
    )
    .toBe(true);
  await page.goto(
    `${control.webUrl}/vod.html?broadcast=${stream}&recording=${recording?.id ?? ""}`,
  );
  const video = page.locator("video");
  await expect(video).toHaveJSProperty("videoWidth", 1280, { timeout: 30_000 });
  await video.evaluate(async (v: HTMLVideoElement) => {
    v.pause();
    v.currentTime = 12.5;
  });
  await clipFromBar(page, "Clip from here");
  await saveDraft(page, 10);
  const past = await followClip(page);
  const offset = Date.parse(past.started_at) - Date.parse(recording?.started_at ?? "");
  console.log(`clip: recording clip of ${past.duration_ms} ms from ${offset} ms in`);
  // From the keyframe at or before 12.5 s, to 22.5 s.
  expect(offset).toBeGreaterThan(11_400);
  expect(offset).toBeLessThanOrEqual(12_500);
  expect(past.duration_ms).toBeGreaterThanOrEqual(10_000);
  expect(past.duration_ms).toBeLessThan(11_200);
  const media = await (
    await page.request.get(past.playlist.replace("index.m3u8", "source/index.m3u8"))
  ).text();
  expect(media).toContain("#EXT-X-BYTERANGE:");
  expect(media).toContain(`/api/vods/${stream}/${recording?.id}/source/`);
  await playThrough(page, past);

  await expect(page.getByRole("link", { name: "#Opening", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "+ #Opening", exact: true }).click();
  await expect(page.getByRole("link", { name: "#Opening", exact: true })).toBeVisible();

  // The maker can tag a clip and find it again through the tag and search.
  await page.getByLabel("Tag", { exact: true }).fill("Close call");
  await page.getByRole("button", { name: "Add tag" }).click();
  await page.getByRole("link", { name: "#Close call" }).click();
  await expect(page.getByRole("heading", { name: "#Close call" })).toBeVisible();
  await expect(page.locator(`a[href="${past.page}"]`)).toBeVisible();
  const hits = await page.request.get("/api/search?q=close-call");
  expect((await hits.json()).clips.map((clip: Clip) => clip.id)).toContain(past.id);
  await page.goto(`${control.webUrl}${past.page}`);

  // The creator renames it; another viewer is offered no rename, and sees the new title.
  const clipUrl = page.url();
  await expect(page.locator("#clip-title")).toHaveText("Opening play");
  await page.locator("#clip-rename").click();
  await page.getByLabel("Title").fill("  The save  ");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("#clip-title")).toHaveText("The save");
  await expect(page).toHaveTitle(/^The save by /);
  await page.reload();
  await expect(page.locator("#clip-title")).toHaveText("The save");
  await expect(page.locator("#clip-rename")).toBeVisible();
  const other = await (await browser.newContext()).newPage();
  await other.goto(clipUrl);
  await expect(other.getByText("Sign in to vote or favourite")).toBeVisible();
  await signUp(other, `other_${run}`);
  await other.goto(clipUrl);
  await expect(other.locator("#clip-title")).toHaveText("The save");
  await expect(other.locator("#clip-views")).toHaveText(/^[1-9]/);
  await expect(other.locator("#clip-rename")).toHaveCount(0);
  await other.getByRole("button", { name: "Vote up" }).click();
  await expect(other.getByText("1 vote", { exact: true })).toBeVisible();
  await other.getByRole("button", { name: "Favourite", exact: true }).click();
  await expect(other.getByRole("button", { name: "Remove favourite" })).toBeVisible();
  await other.getByText("My favourites").click();
  await expect(other.locator(`a[href="${past.page}"]`)).toBeVisible();
  await other.close();
  const listed = await page.request.get(`/api/clips?channel=${stream}`);
  expect((await listed.json()).clips.map((c: { title?: string }) => c.title)).toContain("The save");

  // The page says where the clip came from and links to the broadcast at the clip's time.
  await expect(page.locator("#clip-channel")).toHaveText(stream.replace(/\.hang$/, ""));
  await expect(page.locator("#clip-by")).toHaveText(past.by);
  await expect(page.locator("#clip-date")).not.toBeEmpty();
  await expect(page.locator("#clip-views")).toHaveText(/^[1-9]/);
  // Copy link, by keyboard, puts the clip page's own address on the clipboard.
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const copy = page.getByRole("button", { name: /^(Copy link|Link copied)$/ });
  await copy.focus();
  await page.keyboard.press("Enter");
  await expect(copy).toHaveText("Link copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  expect(page.url()).toContain(`/clip.html?id=${past.id}`);
  const full = page.locator("#clip-broadcast");
  await expect(full).toHaveAttribute("href", new RegExp(`recording=${recording?.id}&t=1[12]$`));
  await full.click();
  await expect(page).toHaveURL(/\/\?broadcast=.*&recording=.*&t=1[12]/);
  const watching = page.locator("video");
  await expect(watching).toHaveJSProperty("videoWidth", 1280, { timeout: 30_000 });
  await expect
    .poll(() => watching.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 })
    .toBeGreaterThan(11);
  await stop(recorder.child);
});

test("Clip is in the player's control bar, on a live stream and on a recording, and Alt+X clips", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const run = unique();
  const stream = `clipbar${run}.hang`;
  const recorder = record(stream, children);
  const publisher = publishBarcode(stream, children);
  await expect.poll(recorder.started, { timeout: 30_000, message: recorder.log() }).toBe(true);
  await signUp(page, `clipbar_${run}`);
  await page.goto(`${control.webUrl}/?broadcast=${stream}`);
  await expectPlaying(page, 1280, 720);
  const bar = page.getByRole("toolbar", { name: "Player controls" });
  // It is in the bar, not in the row under the video, and its tooltip names the key.
  const button = bar.getByRole("button", { name: "Clip the last 30 s" });
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute("title", "Clip the last 30 s (Alt+X)");
  await expect(page.locator(".channel-bar").getByRole("button", { name: /^Clip/ })).toHaveCount(0);

  // Alt+X in a text field belongs to the field.
  await page.evaluate(() => {
    const field = document.createElement("input");
    field.id = "typing";
    document.body.append(field);
  });
  await page.locator("#typing").focus();
  await page.keyboard.press("Alt+KeyX");
  await expect(page.locator("#clip-result")).toBeEmpty();
  await page.locator("#typing").evaluate((field) => field.remove());

  // The Keyboard shortcuts dialog (#414) lists Alt+X for a signed-in viewer, and while it is open
  // the key makes no clip.
  await page.keyboard.press("?");
  const keys = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(keys.getByRole("row", { name: /^Make a clip.* Alt\+X/ })).toBeVisible();
  await page.keyboard.press("Alt+KeyX");
  await expect(page.locator("#clip-result")).toBeEmpty();
  await page.keyboard.press("Escape");
  await expect(keys).toBeHidden();

  // Enough is recorded to clip, then Alt+X makes the clip.
  await page.waitForTimeout(12_000);
  await page.keyboard.press("Alt+KeyX");
  await saveDraft(page);
  const live = await followClip(page);
  expect(live.title).toBe("Opening play");
  expect(live.duration_ms).toBeGreaterThan(5_000);
  expect(live.duration_ms).toBeLessThan(31_500);

  // After the broadcast, the recording's watch page has the button too.
  publisher.kill("SIGINT");
  let recording: { id: string } | undefined;
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/vods?broadcast=${stream}`);
        [recording] = response.ok() ? (await response.json()).recordings : [];
        return recording !== undefined;
      },
      { timeout: 60_000, intervals: [1_000], message: recorder.log() },
    )
    .toBe(true);
  await page.goto(`${control.webUrl}/?broadcast=${stream}&recording=${recording?.id ?? ""}`);
  const video = page.locator("video");
  await expect(video).toHaveJSProperty("videoWidth", 1280, { timeout: 30_000 });
  await video.evaluate((v: HTMLVideoElement) => {
    v.pause();
    v.currentTime = 2;
  });
  await clipFromBar(page, "Clip from here");
  await saveDraft(page, 5);
  const past = await followClip(page);
  expect(past.duration_ms).toBeGreaterThanOrEqual(5_000);
  expect(past.duration_ms).toBeLessThan(6_500);
  await stop(recorder.child);
});

/** Presses Clip in the player's bar, which fades while the pointer rests, so wake it first. */
async function clipFromBar(page: Page, name: string): Promise<void> {
  await page.locator("#player").hover();
  await page
    .getByRole("toolbar", { name: "Player controls" })
    .getByRole("button", { name })
    .click();
}

test("a clip of the last minute of a live stream is made with a title", async ({ page }) => {
  test.setTimeout(240_000);
  const run = unique();
  const stream = `title${run}.hang`;
  const recorder = record(stream, children);
  publishBarcode(stream, children);
  await expect.poll(recorder.started, { timeout: 30_000, message: recorder.log() }).toBe(true);
  await signUp(page, `title_${run}`);
  await page.goto(`${control.webUrl}/?broadcast=${stream}`);
  await expectPlaying(page, 1280, 720);
  // More than 60 s recorded.
  await page.waitForTimeout(70_000);

  // A title that a rename would refuse is refused here too, and makes no clip.
  for (const title of ["x".repeat(101), "a\nb"]) {
    const refused = await page.request.post(`${control.webUrl}/api/clips`, {
      data: { broadcast: stream, duration_ms: 10_000, title },
    });
    expect(refused.status(), await refused.text()).toBe(400);
  }
  const tooLong = await page.request.post(`${control.webUrl}/api/clips`, {
    data: { broadcast: stream, duration_ms: 60_001 },
  });
  expect(tooLong.status()).toBe(400);

  const made = await page.request.post(`${control.webUrl}/api/clips`, {
    data: { broadcast: stream, duration_ms: 60_000, title: "  The whole minute  " },
  });
  expect(made.status(), await made.text()).toBe(201);
  const clip: Clip = await made.json();
  console.log(`clip: live clip of ${clip.duration_ms} ms from ${clip.started_at}`);
  expect(clip.title).toBe("The whole minute");
  // A minute, from the keyframe at or before its start, to the end of its last group.
  expect(clip.duration_ms).toBeGreaterThanOrEqual(59_500);
  expect(clip.duration_ms).toBeLessThan(62_500);

  await page.goto(clip.page);
  await expect(page.locator("#clip-title")).toHaveText("The whole minute");
  await expect(page).toHaveTitle(/^The whole minute by /);
  await playThrough(page, clip);
  await stop(recorder.child);
});

test("a clip's maker or the channel's streamer deletes it, and nobody else can", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const run = unique();
  const channel = `del${run}`;
  const stream = `${channel}.hang`;
  const recorder = record(stream, children);
  const publisher = publishBarcode(stream, children);
  await expect.poll(recorder.started, { timeout: 30_000, message: recorder.log() }).toBe(true);
  // A few seconds are enough to cut clips of two seconds from.
  await page.waitForTimeout(6_000);
  publisher.kill("SIGINT");
  const asked = async (): Promise<string | undefined> => {
    const response = await page.request.get(`/api/vods?broadcast=${stream}`);
    return response.ok() ? (await response.json()).recordings[0]?.id : undefined;
  };
  await expect
    .poll(asked, { timeout: 60_000, intervals: [1_000], message: recorder.log() })
    .toBeTruthy();
  const recording = await asked();
  await stop(recorder.child);

  const maker = `maker_${run}`;
  await signUp(page, maker);
  const clips: Clip[] = [];
  for (const title of ["mine", "theirs", "kept"]) {
    const made = await page.request.post(`${control.webUrl}/api/clips`, {
      data: { broadcast: stream, recording, start_ms: 0, duration_ms: 2_000, title },
    });
    expect(made.status(), await made.text()).toBe(201);
    clips.push(await made.json());
  }
  const [mine, theirs, kept] = clips;
  const tab = (id: string) => page.locator(`a[href="/clip.html?id=${id}"]`);

  // Signed out, the API refuses the delete.
  const signedOut = await (await request.newContext({ baseURL: control.webUrl })).delete(
    `/api/clips/${mine.id}`,
  );
  expect(signedOut.status()).toBe(401);

  // The channel's Clips tab lists all three.
  await page.goto(`${control.webUrl}/channel.html?name=${channel}&tab=clips`);
  for (const clip of clips) await expect(tab(clip.id)).toBeVisible();

  // The maker is asked first; Cancel keeps the clip.
  await page.goto(`${control.webUrl}${mine.page}`);
  await expect(page.locator("#clip-title")).toHaveText("mine");
  await page.locator("#clip-delete").click();
  const dialog = page.getByRole("dialog", { name: "Delete this clip?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect((await page.request.get(`${control.webUrl}/api/clips/${mine.id}`)).status()).toBe(200);
  // Confirming deletes it, and the page says so, also after a reload.
  await page.locator("#clip-delete").click();
  await dialog.getByRole("button", { name: "Delete clip" }).click();
  await expect(page.locator("#clip-missing")).toHaveText("This clip was deleted.");
  await expect(page.locator("#clip-delete")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#clip-missing")).toHaveText("This clip was deleted.");
  expect((await page.request.get(`${control.webUrl}/api/clips/${mine.id}`)).status()).toBe(410);

  // Another viewer is offered no delete, and the API refuses them.
  const other = await (await browser.newContext()).newPage();
  await signUp(other, `other_${run}`);
  await other.goto(`${control.webUrl}${theirs.page}`);
  await expect(other.locator("#clip-title")).toHaveText("theirs");
  await expect(other.locator("#clip-delete")).toHaveCount(0);
  expect((await other.request.delete(`${control.webUrl}/api/clips/${theirs.id}`)).status()).toBe(
    403,
  );
  await other.close();

  // The channel's streamer may delete a viewer's clip.
  const owner = await (await browser.newContext()).newPage();
  await signUp(owner, channel, "streamer");
  await owner.goto(`${control.webUrl}${theirs.page}`);
  await owner.locator("#clip-delete").click();
  await owner.getByRole("button", { name: "Delete clip" }).last().click();
  await expect(owner.locator("#clip-missing")).toHaveText("This clip was deleted.");
  await owner.close();

  // Deleted clips are gone from the Clips tab and from search; the other clip is not.
  await page.goto(`${control.webUrl}/channel.html?name=${channel}&tab=clips`);
  await expect(tab(kept.id)).toBeVisible();
  await expect(tab(mine.id)).toHaveCount(0);
  await expect(tab(theirs.id)).toHaveCount(0);
  const found = await (await page.request.get(`${control.webUrl}/api/search?q=${channel}`)).json();
  expect(found.clips.map((c: { id: string }) => c.id)).toEqual([kept.id]);
});

/** Follows the link the page shows to the clip it made, and reads the clip. */
async function followClip(page: Page): Promise<Clip> {
  const link = page.locator("#clip-link");
  await expect(link, (await page.locator("#clip-result").textContent()) ?? "").toBeVisible({
    timeout: 30_000,
  });
  await link.click();
  await expect(page).toHaveURL(/\/clip\.html\?id=/);
  const id = new URL(page.url()).searchParams.get("id");
  const response = await page.request.get(`/api/clips/${id}`);
  expect(response.ok()).toBe(true);
  return response.json();
}

/**
 * Plays the clip on its page: its first frame is the one captured at its start, and it runs
 * to its end in about its duration. Returns the burned clock of its last frame.
 */
async function playThrough(page: Page, clip: Clip): Promise<{ last: number }> {
  const video = page.locator("video");
  await expect(video).toHaveJSProperty("videoWidth", 1280, { timeout: 30_000 });
  const duration = await video.evaluate((v: HTMLVideoElement) => v.duration);
  expect(Math.abs(duration * 1000 - clip.duration_ms)).toBeLessThan(1_000);
  const first = await frameAt(page, 0);
  const error = sinceBurned(Date.parse(clip.started_at), first);
  console.log(`clip: first frame ${error} ms from the clip's start`);
  expect(Math.abs(error)).toBeLessThan(1_000);
  const last = await frameAt(page, duration - 0.1);
  expect(sinceBurned(last, first) / 1000).toBeGreaterThan(duration - 1.5);
  // play() settles only once it plays, so its promise is not awaited: a stall shows below.
  await video.evaluate((v: HTMLVideoElement) => {
    v.play().catch(() => {});
  });
  const stalled = await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.ended), { timeout: 15_000 })
    .toBe(true)
    .then(
      () => undefined,
      (error: Error) => error,
    );
  if (stalled) throw new Error(`${stalled.message}\n${await playerState(page, clip)}`);
  return { last };
}

/** The clip's media playlists and what the player buffered, for a failure message. */
async function playerState(page: Page, clip: Clip): Promise<string> {
  const playlists = [];
  for (const name of ["source", "audio"]) {
    const response = await page.request.get(
      clip.playlist.replace("index.m3u8", `${name}/index.m3u8`),
    );
    playlists.push(`${name}:\n${await response.text()}`);
  }
  const state = await page.evaluate(() => {
    const video = document.querySelector("video") as HTMLVideoElement;
    const ranges = (b: TimeRanges) =>
      [...Array(b.length).keys()]
        .map((i) => `${b.start(i).toFixed(3)}-${b.end(i).toFixed(3)}`)
        .join(", ");
    const { mse, hlsTest } = window as unknown as {
      mse: { log: string[]; sources: [string, SourceBuffer][] };
      hlsTest: { log: string[]; hls?: Record<string, unknown> };
    };
    const buffers = mse.sources.map(([kind, b]) => {
      try {
        return `${kind} ${ranges(b.buffered)}`;
      } catch {
        return `${kind} removed`;
      }
    });
    // Both stream controllers must reach the end of their playlist before hls.js ends the
    // MediaSource.
    const controllers = ["streamController", "audioStreamController"].map((name) => {
      const c = hlsTest.hls?.[name] as Record<string, unknown> | undefined;
      if (!c) return `${name} none`;
      const tracker = c.fragmentTracker as { endListFragments?: Record<string, unknown> };
      const ends = Object.entries(tracker?.endListFragments ?? {}).map(([type, e]) => {
        const entity = e as { buffered: boolean; range: Record<string, { partial: boolean }> };
        const partial = Object.entries(entity.range)
          .map(([k, r]) => `${k}${r.partial ? " partial" : ""}`)
          .join("/");
        return `${type} buffered ${entity.buffered} ${partial}`;
      });
      // What `_streamEnded` in hls.js's base-stream-controller.ts sees on each tick.
      type Info = { start: number; end: number; len: number; nextStart?: number };
      type Controller = {
        getMainFwdBufferInfo?: () => Info | null;
        getFwdBufferInfo: (b: unknown, type: string) => Info | null;
        getLevelDetails: () => { live: boolean; edge: number; fragments: unknown[] } | undefined;
        _streamEnded: (b: Info, d: unknown) => boolean;
        mediaBuffer: unknown;
        levels?: { details?: { live: boolean; edge: number } }[];
        trackId?: number;
      };
      const k = c as unknown as Controller;
      let checks: string;
      try {
        const info = k.getMainFwdBufferInfo
          ? k.getMainFwdBufferInfo()
          : k.getFwdBufferInfo(k.mediaBuffer, "audio");
        const details =
          k.trackId === undefined ? k.getLevelDetails() : k.levels?.[k.trackId]?.details;
        const ended = info && details ? k._streamEnded(info, details) : "n/a";
        checks = `info ${JSON.stringify(info && { ...info, buffered: undefined })}, edge ${details?.edge}, live ${details?.live}, streamEnded ${ended}`;
      } catch (error) {
        checks = `checks threw ${error}`;
      }
      const flags = [
        "altAudio",
        "audioOnly",
        "buffering",
        "switchingTrack",
        "bufferFlushed",
        "flushing",
        "lastCurrentTime",
        "nextLoadPosition",
        "startPosition",
        "loadingParts",
      ]
        .map(
          (f) =>
            `${f}=${((v) => (v && typeof v === "object" ? "object" : String(v)))((c as Record<string, unknown>)[f])}`,
        )
        .join(" ");
      return `${name} state ${c.state}, end lists: ${ends.join(", ") || "none"}; ${checks}; ${flags}`;
    });
    return [
      `at ${video.currentTime} of ${video.duration}, readyState ${video.readyState}, paused ${video.paused}`,
      `buffered ${ranges(video.buffered)}; ${buffers.join("; ")}`,
      ...controllers,
      ...mse.log.slice(-40),
      "hls.js:",
      ...hlsTest.log.slice(-400),
    ].join("\n");
  });
  return `${state}\n${playlists.join("\n")}`;
}

/** The burned clock of the frame shown at `time` seconds. */
async function frameAt(page: Page, time: number): Promise<number> {
  const burned = await page.evaluate(
    async ({ module, time }) => {
      const { burnedClock: read }: { burnedClock: typeof burnedClock } = await import(module);
      const video = document.querySelector("video") as HTMLVideoElement;
      video.pause();
      const shown = new Promise<boolean>((resolve) => {
        video.requestVideoFrameCallback(() => resolve(true));
        setTimeout(() => resolve(false), 10_000);
      });
      video.currentTime = time;
      if (!(await shown)) {
        const ranges = [...Array(video.buffered.length).keys()].map(
          (i) => `${video.buffered.start(i)}-${video.buffered.end(i)}`,
        );
        throw new Error(
          `no frame at ${time} s of ${video.duration}; buffered ${ranges.join(", ")}`,
        );
      }
      return read(video, 1280, 720)();
    },
    { module: "/e2e/burned.ts", time },
  );
  expect(burned).toBeDefined();
  return burned as number;
}

async function saveDraft(page: Page, seconds?: number) {
  const panel = page.getByRole("dialog", { name: "Create clip" });
  const save = panel.getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await expect(panel.locator("video")).toHaveJSProperty("videoWidth", 1280, { timeout: 15000 });
  await expect
    .poll(() => panel.locator("video").evaluate((v: HTMLVideoElement) => v.played.length))
    .toBeGreaterThan(0);
  if (seconds) {
    const end = panel.getByRole("slider", { name: "End" });
    await end.press("Home");
    for (let i = 1; i < seconds; i++) await end.press("ArrowRight");
  }
  await panel.getByLabel("Clip title").fill("Opening play");
  await save.click();
}
