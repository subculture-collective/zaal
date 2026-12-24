// A past broadcast end to end: a stream with the wall clock burned in is recorded by
// services/recorder to a local Garage while a viewer chats, ends, appears on its watch page
// with its duration, and plays and seeks as HLS VOD in hls.js with its chat replayed in step.
import { type ChildProcess, execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { sinceBurned } from "./burned.ts";
import { sql } from "./database.ts";
import { checkPhoneControls, expectPlaying } from "./player.ts";
import { publishBarcode, record, stop, stopAll } from "./recording.ts";
import { openGroup, openSettings } from "./settings-menu.ts";
import { control } from "./stack.ts";

const children: ChildProcess[] = [];
test.use({ permissions: ["clipboard-read", "clipboard-write"] });
// Burned clock against the page's chat: the panel checks every 100 ms, and the capture clock
// runs up to about 0.3 s from the burned one (web/chat/README.md).
const TOLERANCE_MS = 500;

test.afterEach(() => stopAll(children));

test("a deck play and a marker mark the captured picture on the growing and finished recording, which downloads as one file", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  const owner = `ch${unique()}`;
  const stream = `${owner}.hang`;
  const base = control.webUrl;
  await signUp(page, owner, "streamer");
  expect(
    (
      await page.request.put(`${base}/api/me/deck`, {
        data: { enabled: true, command: "!submit", chapter_on_open: true },
      })
    ).status(),
  ).toBe(204);
  await sql(`INSERT INTO deck_items(channel_id,status,kind,url,normalized_url,title)
    SELECT id,'approved','article','https://example.invalid','https://example.invalid','The opening'
    FROM users WHERE name='${owner}'`);
  const deck = `${base}/api/channels/${owner}/deck`;
  const {
    items: [item],
  } = await (await page.request.get(deck)).json();

  const recorder = record(stream, children);
  const publisher = publishBarcode(stream, children);
  await expect.poll(recorder.started, { timeout: 30_000 }).toBe(true);
  await page.goto(`${base}/?broadcast=${stream}`);
  await expect(page.getByRole("slider", { name: "Seek" })).toBeVisible({ timeout: 35_000 });
  const played = Date.now();
  for (const action of ["play", "play", "finish"]) {
    expect((await page.request.put(`${deck}/${item.id}`, { data: { action } })).status()).toBe(204);
  }

  const chapter = page
    .getByRole("region", { name: "Chapters" })
    .getByRole("button", { name: /The opening/ });
  const ticks = page.locator(".chapter-ticks > span");
  await expect(chapter).toBeVisible({ timeout: 25_000 });
  await expect(ticks).toHaveCount(1);
  await chapter.click();
  await expect(page.getByRole("button", { name: "Return to live" })).toBeVisible();
  // A marker from the desk becomes a chapter too.
  const marked = await page.request.post(`${base}/api/channel/markers`, {
    data: { description: "A good part" },
  });
  expect(marked.status()).toBe(201);
  await expect(ticks).toHaveCount(2, { timeout: 25_000 });

  publisher.kill("SIGINT");
  const list = async () =>
    (await (await page.request.get(`/api/vods?broadcast=${stream}`)).json()).recordings;
  await expect
    .poll(async () => (await list()).length, { timeout: 60_000, intervals: [1_000] })
    .toBe(1);
  const [recording] = await list();
  expect(recording.chapters).toHaveLength(2);
  const [mark, second] = recording.chapters;
  expect(mark).toEqual({ offset_ms: expect.any(Number), title: "The opening" });
  expect(second).toEqual({ offset_ms: expect.any(Number), title: "A good part" });
  expect(Math.abs(Date.parse(recording.started_at) + mark.offset_ms - played)).toBeLessThan(1000);

  // Its streamer saves it as one file, which plays as long as the page says.
  const download = await page.request.get(
    `${base}/api/vods/${stream}/${recording.id}/download.mp4`,
  );
  expect(download.status()).toBe(200);
  const file = info.outputPath("download.mp4");
  await writeFile(file, await download.body());
  const run = promisify(execFile);
  const decoded = await run("ffmpeg", ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"]);
  expect(decoded.stderr).toBe("");
  const probed = JSON.parse(
    (await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]))
      .stdout,
  );
  expect(probed.streams.map((s: { codec_tag_string: string }) => s.codec_tag_string)).toEqual([
    "avc1",
    "mp4a",
  ]);
  expect(Math.abs(probed.format.duration * 1000 - recording.duration_ms)).toBeLessThan(1000);

  await page.goto(`${base}/?broadcast=${stream}&recording=${recording.id}`);
  await expect(ticks).toHaveCount(2);
  await expect.poll(() => position(page)).toBeGreaterThan(0);
  await chapter.click();
  await expect.poll(() => position(page)).toBeGreaterThanOrEqual(mark.offset_ms / 1000 - 0.1);
  const [frame] = await sample(page, 1);
  const error = sinceBurned(played, frame.burned);
  console.log(
    `vod: deck chapter at ${mark.offset_ms} ms, picture within ${Math.abs(error)} ms of play`,
  );
  expect(Math.abs(error)).toBeLessThan(1000);
});

test("a finished broadcast lists with its duration, and plays and seeks with its chat in step", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const run = unique();
  const stream = `vod${run}.hang`;
  const recorder = record(stream, children);
  const publisher = publishBarcode(stream, children);
  // Recording before anyone chats, so that every message falls inside the recording.
  await expect
    .poll(
      () => /\/source\/ <- .*\/audio\/ <- |\/audio\/ <- .*\/source\/ <- /s.test(recorder.log()),
      {
        timeout: 30_000,
        message: recorder.log(),
      },
    )
    .toBe(true);

  // A viewer watches it live and chats.
  await signUp(page, `vod_${run}`);
  await page.goto(`${control.webUrl}/?broadcast=${stream}`);
  await expect(page.locator("#chat-status")).toHaveText(`joined chat:${stream} as vod_${run}`);
  await expectPlaying(page, 1280, 720);
  const sent: { text: string; at: number }[] = [];
  for (const text of ["first", "second", "third"]) {
    await page.waitForTimeout(4_000);
    await page.getByLabel("Message").fill(`${text} ${run}`);
    await page.getByLabel("Message").press("Enter");
    const item = page.locator("#chat-log li", { hasText: `${text} ${run}` });
    await expect(item).toBeVisible({ timeout: 10_000 });
    // Live chat keeps the time of day; the video time is for a replay.
    await expect(item.locator("time.chat-time")).toBeVisible();
    await expect(item.locator(".chat-video-time")).toHaveCount(0);
    sent.push({ text, at: Number(await item.getAttribute("data-received-at")) });
  }
  await page.waitForTimeout(4_000);
  publisher.kill("SIGINT");

  // Listed once the recorder marks it ended.
  let listed: { id: string; started_at: string; duration_ms: number; playlist: string }[] = [];
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/vods?broadcast=${stream}`);
        listed = response.ok() ? (await response.json()).recordings : [];
        return listed.length;
      },
      { timeout: 60_000, intervals: [1_000], message: recorder.log() },
    )
    .toBe(1);
  const [recording] = listed;
  const started = Date.parse(recording.started_at);
  const ended = started + recording.duration_ms;
  console.log(
    `vod: recorded ${recording.duration_ms} ms from ${recording.started_at}; messages at ${sent.map((m) => m.at - started).join(", ")} ms`,
  );
  // About 20 s of broadcast, of which the recorder may miss the start.
  expect(recording.duration_ms).toBeGreaterThan(12_000);
  expect(recording.duration_ms).toBeLessThan(30_000);
  for (const message of sent) {
    expect(message.at).toBeGreaterThan(started);
    expect(message.at).toBeLessThan(ended);
  }

  // The playlists describe what the recorder stored.
  const master = await (await page.request.get(recording.playlist)).text();
  expect(master).toContain('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio"');
  expect(master).toMatch(/CODECS="avc[13]\.[0-9a-f]{6},mp4a\.40\.2",RESOLUTION=1280x720/);
  const media = await (
    await page.request.get(recording.playlist.replace("index.m3u8", "source/index.m3u8"))
  ).text();
  expect(media).toContain("#EXT-X-PLAYLIST-TYPE:VOD");
  expect(media).toContain("#EXT-X-ENDLIST");
  expect(media).toContain(`#EXT-X-PROGRAM-DATE-TIME:${new Date(started).toISOString()}`);

  // The channel's videos tab lists it with its duration and the one view this test made by
  // fetching its playlist above.
  await page.goto(`${control.webUrl}/@${stream.replace(".hang", "")}?tab=videos`);
  const entry = page.locator(".channel-video");
  await expect(entry).toHaveCount(1);
  await expect(entry.locator(".past-duration")).toHaveText(minutesSeconds(recording.duration_ms));
  await expect(entry.getByText(/^1 view( · |$)/)).toBeVisible();

  await entry.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/watch\/[^/]+\/recordings\//);
  await expect(page.locator("#chat-status")).toHaveText(`3 messages in chat:${stream}`);
  const video = page.locator("video");
  await expect(video).toHaveJSProperty("videoWidth", 1280, { timeout: 30_000 });
  await expect.poll(() => position(page)).toBeGreaterThan(1);

  // Playing from the start, each message shows when the picture reaches it.
  const fromStart = await sample(page, 60);
  check(fromStart, sent);

  // Seeking forwards shows what the picture passed; back, hides it again.
  for (const at of [sent[2].at + 2_000, sent[0].at - 2_000, sent[1].at + 1_000]) {
    const target = (at - started) / 1000;
    await video.evaluate((v: HTMLVideoElement, t) => {
      v.currentTime = t;
    }, target);
    await expect.poll(() => position(page)).toBeGreaterThan(target + 0.5);
    const samples = await sample(page, 30);
    check(samples, sent);
    // The picture after a seek is the one recorded at that time.
    const error = -sinceBurned(started + samples[0].position * 1000, samples[0].burned);
    console.log(`vod: seek to ${target.toFixed(1)} s shows the picture of ${error} ms later`);
    expect(Math.abs(error)).toBeLessThan(1_000);
  }

  // Share copies a link to the recording that starts where the picture is now.
  await video.evaluate((v: HTMLVideoElement) => v.pause());
  await page.getByRole("button", { name: "Unmute" }).click();
  await expect(video).toHaveJSProperty("muted", false);
  await expect(page.getByRole("button", { name: "Mute", exact: true })).toBeVisible();
  await page.keyboard.press("m");
  await expect(video).toHaveJSProperty("muted", true);
  await page.locator("#volume").fill("0.5");
  await expect(video).toHaveJSProperty("volume", 0.5);
  await expect(video).toHaveJSProperty("muted", false);
  const shareAt = await position(page);
  // Its name changes to "Link copied" for a moment.
  const share = page.getByRole("button", { name: /^(Share|Link copied)$/ });
  await share.focus();
  await page.keyboard.press("Enter");
  const link = page.getByLabel("Link to share");
  expect(new URL(await link.inputValue()).searchParams.has("t")).toBe(false);
  await page.getByLabel(/Start at /).check();
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByRole("button", { name: "Link copied" })).toBeVisible();
  await page.keyboard.press("Escape");
  const shared = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  // The link is the recording's own path, with only the start time in the query.
  expect(shared.pathname).toBe(new URL(page.url()).pathname);
  expect(shared.pathname).toMatch(new RegExp(`^/watch/${stream.replace(".hang", "")}/recordings/`));
  expect(Math.abs(Number(shared.searchParams.get("t")) - shareAt)).toBeLessThan(1.5);

  const home = await page.context().newPage();
  await home.goto(`${control.webUrl}/`);
  const resume = home.getByRole("region", { name: "Continue watching" });
  await expect(resume).toBeVisible();
  const href = await resume.locator(".past-link").getAttribute("href");
  const resumed = new URL(href ?? "", home.url());
  expect(resumed.pathname).toBe(shared.pathname);
  expect(Number(resumed.searchParams.get("t"))).toBeGreaterThan(0);
  await home.close();

  await checkSeekLabel(page, browser);
  await checkStartTime(page, stream, recording.id);

  // It ends on the recording's last picture, still dated.
  await video.evaluate((v: HTMLVideoElement) => {
    void v.play();
    v.currentTime = v.duration - 0.5;
  });
  await expect(video).toHaveJSProperty("ended", true, { timeout: 15_000 });
  await expect(page.locator("#chat-log li")).toHaveCount(3);

  await checkVideoTimes(page, sent, started);

  // The chat settings apply to the replay too: its size, and its times, which are times into the
  // video, so the hour cycle leaves them as they are and the timestamps setting hides them.
  const menu = await openSettings(page);
  await openGroup(menu, "Appearance");
  await menu.getByLabel("Text size").selectOption("xlarge");
  await menu.getByLabel("Time format").selectOption("24");
  await expect(page.locator("#chat-log")).toHaveClass(/size-xlarge/);
  const times = page.locator("#chat-log .chat-video-time");
  await expect(times.first()).toHaveText(minutesSeconds(sent[0].at - started));
  await menu.getByLabel("Show timestamps").uncheck();
  await expect(times.first()).toBeHidden();

  // Not live, the channel's watch page offers the recording in its offline card (#409) and the
  // link plays it. This comes last because playing it counts a view. The broadcast ended, but its
  // importer still holds it on the relay, so the directory lists it until that stops too.
  await Promise.all(children.filter((child) => child !== recorder.child).map(stop));
  await expect
    .poll(async () => {
      const { channels } = await (await page.request.get(`${control.webUrl}/api/directory`)).json();
      return channels.some((channel: { broadcast: string }) => channel.broadcast === stream);
    })
    .toBe(false);
  // A channel is a streamer's, so it needs an account named as the stream.
  const visitor = await browser.newContext();
  const watcher = await visitor.newPage();
  await signUp(watcher, stream.replace(".hang", ""), "streamer");
  await watcher.goto(`${control.webUrl}/?broadcast=${stream}`);
  const last = watcher
    .getByRole("region", { name: "Offline" })
    .getByRole("link", { name: /Last broadcast: .*(just now|\d+ minutes? ago)/ });
  await expect(last).toBeVisible({ timeout: 30_000 });
  await last.click();
  await expect(watcher).toHaveURL(/\/watch\/[^/]+\/recordings\//);
  await expect(watcher.locator("video")).toHaveJSProperty("videoWidth", 1280, { timeout: 30_000 });
  await visitor.close();
  await stop(recorder.child);
});

/**
 * A recording's own address starts at its `t`, on a direct load and on a refresh, and so does an
 * old bookmark, which moves to that address.
 */
async function checkStartTime(page: Page, stream: string, id: string): Promise<void> {
  const address = `/watch/${stream.replace(".hang", "")}/recordings/${id}?t=5`;
  const tab = await page.context().newPage();
  const video = tab.locator("video");
  const seeked = async () => {
    await expect(video).toHaveJSProperty("videoWidth", 1280, { timeout: 30_000 });
    await expect.poll(() => position(tab)).toBeGreaterThanOrEqual(5);
    expect(await position(tab)).toBeLessThan(15);
  };
  await tab.goto(`${control.webUrl}${address}`);
  await seeked();
  await tab.reload();
  await expect(tab).toHaveURL(`${control.webUrl}${address}`);
  await seeked();
  await tab.goto(
    `${control.webUrl}/vod.html?${new URLSearchParams({ broadcast: stream, recording: id, t: "5" })}`,
  );
  await expect(tab).toHaveURL(`${control.webUrl}${address}`);
  await seeked();
  await tab.close();
}

/**
 * Each replayed message shows its place in the video, as the seek bar would write it, and its
 * time is a button that seeks there: a paused video stays paused and a playing one plays on,
 * with the chat following the picture either way.
 */
async function checkVideoTimes(
  page: Page,
  sent: { text: string; at: number }[],
  started: number,
): Promise<void> {
  const video = page.locator("video");
  const row = (i: number) => page.locator("#chat-log li", { hasText: sent[i].text });
  for (const [i, { at }] of sent.entries()) {
    const time = row(i).locator("button.chat-video-time");
    await expect(time).toHaveText(minutesSeconds(at - started));
    await expect(time).toHaveAccessibleName(`Seek to ${minutesSeconds(at - started)}`);
  }

  // Paused, a seek lands on the message and shows the chat up to it and no further.
  await video.evaluate((v: HTMLVideoElement) => v.pause());
  await row(1)
    .getByRole("button", { name: /^Seek to / })
    .click();
  const second = (sent[1].at - started) / 1000;
  await expect.poll(() => position(page)).toBeGreaterThan(second - 0.05);
  expect(Math.abs((await position(page)) - second)).toBeLessThan(1);
  await expect(video).toHaveJSProperty("paused", true);
  await expect(page.locator("#chat-log li")).toHaveCount(2);
  await expect(row(1)).toBeVisible();
  await expect(row(2)).toHaveCount(0);

  // Playing, it plays on from there and the next message arrives with the picture.
  await video.evaluate((v: HTMLVideoElement) => void v.play());
  await expect(page.locator("#chat-log li")).toHaveCount(3, { timeout: 15_000 });
  const first = (sent[0].at - started) / 1000;
  await row(0)
    .getByRole("button", { name: /^Seek to / })
    .click();
  await expect.poll(() => position(page)).toBeLessThan(first + 2);
  await expect(video).toHaveJSProperty("paused", false);
  expect(Math.abs((await position(page)) - first)).toBeLessThan(2);
  await expect(page.locator("#chat-log li")).toHaveCount(1);
  await expect(page.locator("#chat-log li")).toHaveCount(3, { timeout: 15_000 });
}

/** The seek bar's label reads "4:31" or "1:02:07" as seconds. */
function labelSeconds(text: string): number {
  return text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * Hovering the seek bar shows the time under the pointer, inside the player at both ends of the
 * bar; a finger shows none, and nor does a phone's mouse, whose primary input cannot hover.
 */
async function checkSeekLabel(page: Page, browser: Browser): Promise<void> {
  const seek = page.getByRole("slider", { name: "Seek" });
  const label = page.locator(".player-seek-label");
  const frame = page.locator(".player-frame");
  const duration = await page.locator("video").evaluate((v: HTMLVideoElement) => v.duration);
  await expect(seek).toHaveAttribute("aria-valuetext", /^\d+:\d{2}$/);
  await expect(label).toHaveCount(0);
  const bar = await seek.boundingBox();
  const area = await frame.boundingBox();
  if (!bar || !area) throw new Error("the seek bar is not drawn");
  const y = bar.y + bar.height / 2;
  // The thumb's centre runs half its width in from each end of the input (16 px wide).
  const at = (fraction: number) => bar.x + 8 + fraction * (bar.width - 16);

  for (const fraction of [0.25, 0.5, 0.9]) {
    await page.mouse.move(at(fraction), y);
    await expect(label).toBeVisible();
    expect(
      Math.abs(labelSeconds((await label.textContent()) ?? "") - fraction * duration),
    ).toBeLessThan(1.5);
  }

  // At each end of the bar it says the first and last second, and stays inside the player.
  for (const [x, shows] of [
    [bar.x + 1, "0:00"],
    [bar.x + bar.width - 1, formatSeconds(duration)],
  ] as const) {
    await page.mouse.move(x, y);
    await expect(label).toHaveText(shows);
    const box = await label.boundingBox();
    if (!box) throw new Error("the label is not drawn");
    expect(box.x).toBeGreaterThanOrEqual(area.x);
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
    expect(box.y).toBeGreaterThanOrEqual(area.y);
    expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height);
  }
  await page.mouse.move(bar.x + bar.width / 2, area.y + 5);
  await expect(label).toHaveCount(0);

  // A touch pointer shows none; a phone's mouse cannot hover, so its label stays hidden.
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 412, height: 800 },
  });
  try {
    const phone = await context.newPage();
    await phone.goto(page.url());
    const phoneSeek = phone.getByRole("slider", { name: "Seek" });
    await expect(phoneSeek).toBeVisible({ timeout: 30_000 });
    await checkPhoneControls(phone);
    const phoneBar = await phoneSeek.boundingBox();
    if (!phoneBar) throw new Error("the seek bar is not drawn on the phone");
    await phone.touchscreen.tap(phoneBar.x + phoneBar.width / 2, phoneBar.y + phoneBar.height / 2);
    await phone.waitForTimeout(300);
    await expect(phone.locator(".player-seek-label")).toHaveCount(0);
    // The first move shows the bar, if it had faded; the second is onto the seek bar.
    await phone.mouse.move(phoneBar.x + phoneBar.width / 2, phoneBar.y - 100);
    await phone.mouse.move(phoneBar.x + phoneBar.width / 3, phoneBar.y + phoneBar.height / 2);
    await expect(phone.locator(".player-seek-label")).toHaveCount(1);
    await expect(phone.locator(".player-seek-label")).toBeHidden();
  } finally {
    await context.close();
  }
}

function formatSeconds(seconds: number): string {
  return minutesSeconds(seconds * 1000);
}

function minutesSeconds(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function position(page: Page): Promise<number> {
  return page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime);
}

interface Sample {
  burned: number;
  position: number;
  shown: number[];
}

/** Runs in the page: the burned clock of `count` frames, and which messages show beside each. */
function sample(page: Page, count: number): Promise<Sample[]> {
  return page.evaluate(
    async ({ module, count }) => {
      const { burnedClock }: typeof import("./burned.ts") = await import(module);
      const video = document.querySelector("video") as HTMLVideoElement;
      const read = burnedClock(video, 1280, 720);
      const samples: { burned: number; position: number; shown: number[] }[] = [];
      await new Promise<void>((resolve) => {
        const giveUp = setTimeout(resolve, 20_000);
        const onFrame = () => {
          const burned = read();
          if (burned !== undefined) {
            samples.push({
              burned,
              position: video.currentTime,
              shown: [...document.querySelectorAll<HTMLElement>("#chat-log li")].map((li) =>
                Number(li.dataset.receivedAt),
              ),
            });
          }
          if (samples.length < count) {
            video.requestVideoFrameCallback(onFrame);
          } else {
            clearTimeout(giveUp);
            resolve();
          }
        };
        video.requestVideoFrameCallback(onFrame);
      });
      return samples;
    },
    { module: "/e2e/burned.ts", count },
  );
}

/**
 * Each message shows beside a frame captured after it was received, and not beside one
 * captured before, outside the tolerance.
 */
function check(samples: Sample[], sent: { text: string; at: number }[]): void {
  expect(samples.length).toBeGreaterThan(10);
  for (const { burned, shown } of samples) {
    for (const { text, at } of sent) {
      const ahead = -sinceBurned(at, burned);
      if (Math.abs(ahead) < TOLERANCE_MS) continue;
      expect(shown.includes(at), `${text} at ${ahead} ms from the picture`).toBe(ahead > 0);
    }
  }
}
