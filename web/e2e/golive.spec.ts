// Going live from the producer desk (issue #759): a camera published straight to the relay, as
// viewers get it over MoQ and LL-HLS and as the recorder keeps it, through token renewals, a slow
// connection, a dropped one, and the ends a streamer or a sign-out makes. And what the streamer adds
// to it (#791): a shared screen with its sound, a scene, the chat and alerts.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { expectPlaying } from "./player.ts";
import { record, stopAll } from "./recording.ts";
import { control, golive, ports, relayAuth, relayUrl, slowlive } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

declare global {
  interface Window {
    watched: Watched;
    loseCamera: () => void;
  }
}

interface Watched {
  /** How many pictures were seen, and when the last of them came. */
  pictures: number;
  changed: number;
  /** When the picture stood still for more than 100 ms, and for how long. */
  stills: { from: number; ms: number }[];
}

const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
// Chromium's own fake camera shows a plain picture that takes next to no bitrate. This one, with
// some noise as a real camera has, fills the bitrate the streamer picks.
const camera = path.join(file("../../.tools/e2e/"), `camera-${ports.web}.mjpeg`);
test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-video-capture=${camera}`,
    ],
  },
});

const children: ChildProcess[] = [];

test.beforeAll(() => {
  const picture = "testsrc2=size=1280x720:rate=30,noise=alls=12:allf=t";
  const made = spawnSync(
    "ffmpeg",
    ["-v", "error", "-y", "-f", "lavfi", "-i", picture, "-t", "4", "-q:v", "4", camera],
    { encoding: "utf8" },
  );
  expect(made.status, made.stderr).toBe(0);
});

test.afterEach(() => stopAll(children));

test("a camera goes live from the desk, for MoQ and LL-HLS viewers and the recorder, until Stop", async ({
  page,
  browser,
}) => {
  test.setTimeout(400_000);
  const { stream } = golive;
  await page.addInitScript(copyCamera);
  await page.addInitScript(blueScreen);
  const recorder = record(stream, children);
  startPackager(golive.env, stream);
  await signUpStreamer(page, golive.owner);
  const sockets = relaySockets(page);
  const tokens = tokenRequests(page);

  const wentLive = await goLiveWith(page, { title: "Live from my kitchen" });
  const strip = page.getByRole("region", { name: "Stream from this browser" });

  const viewer = await browser.newPage();
  await viewer.goto(`${control.webUrl}/?broadcast=${stream}`);
  await expectPlaying(viewer, 1280, 720);
  await expect(viewer.getByText("Live from my kitchen").first()).toBeVisible();

  const hls = await watchHls(browser, golive);
  await expect.poll(() => size(hls), { timeout: 60_000 }).toEqual([1280, 720]);
  const master = await (await fetch(golive.url)).text();
  expect(master).toMatch(/CODECS="avc[13]\.[0-9a-f]{6},(mp4a\.40\.2|opus)",RESOLUTION=1280x720/i);
  await expect.poll(() => soundBytes(hls)).toBeGreaterThan(0);
  await expect.poll(recorder.started, { message: recorder.log() }).toBe(true);

  // Tokens last 15 s here. Two renewals, and neither kind of viewer sees one.
  const asked = tokens.length;
  await Promise.all([viewer, hls].map(measureStill));
  await expect.poll(() => tokens.length, { timeout: 60_000 }).toBeGreaterThanOrEqual(asked + 2);
  await page.waitForTimeout(3_000);
  const watched = await Promise.all([viewer, hls].map(whatWasSeen));
  const [moqStill, hlsStill] = watched.map(longest);
  const near = watched.map(({ stills }) =>
    stills.flatMap(({ from, ms }) => {
      if (ms < 500) return [];
      const renewed = tokens.findLast((at) => at <= from + ms) ?? 0;
      return `${ms} ms, ${from - renewed} ms after a new token`;
    }),
  );
  const summary = `through ${tokens.length - asked} renewals the longest still picture was ${moqStill} ms over MoQ and ${hlsStill} ms over LL-HLS, in ${watched.map(({ pictures }) => pictures).join(" and ")} pictures (${JSON.stringify(near)})`;
  test.info().annotations.push({ type: "golive", description: summary });
  console.log(`golive: ${summary}; ${await strip.locator(".hint").first().textContent()}`);
  expect(moqStill).toBeLessThan(1_000);
  // hls.js waits now and then on a busy test machine, whatever the publisher does.
  expect(hlsStill).toBeLessThan(2_000);

  // A camera that is off shows viewers nothing. One that went is opened again in the same stream,
  // which stays one recording (below).
  const picture = async (is: "there" | "black") => {
    for (const each of [viewer, hls]) {
      const light = expect.poll(() => brightness(each), { timeout: 30_000 });
      if (is === "black") await light.toBeLessThan(10);
      else await light.toBeGreaterThan(50);
    }
  };
  await picture("there");
  await strip.getByRole("button", { name: "Turn camera off" }).click();
  await picture("black");
  await strip.getByRole("button", { name: "Turn camera off" }).click();
  await picture("there");
  await page.evaluate(() => window.loseCamera());
  await expect(strip.getByRole("alert")).toContainText("Your camera stopped.");
  await picture("black");
  await strip.getByRole("button", { name: "Try again" }).click();
  await expect(strip.getByRole("alert")).toBeHidden();
  await picture("there");

  await addToPicture(page, [viewer, hls]);
  await picture("there");
  // The same connection all the time.
  expect(sockets).toHaveLength(1);

  // Leaving the page asks first.
  const question = page.waitForEvent("dialog");
  const leaving = page.getByRole("link", { name: "Browse", exact: true }).first().click();
  const dialog = await question;
  expect(dialog.message()).toContain("end your stream");
  await dialog.dismiss();
  await leaving;
  await expect(strip.getByText("Live from this browser")).toBeVisible();

  await strip.getByRole("button", { name: "Stop streaming" }).click();
  const lasted = Date.now() - wentLive;
  const start = strip.getByRole("button", { name: "Go live from this browser" });
  await expect(start).toBeVisible();
  await expect(viewer.getByRole("region", { name: "Offline" })).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await fetch(golive.url)).status, { timeout: 20_000 }).toBe(404);

  // A second stream from the same page is a recording of its own.
  await expect.poll(() => recordings(page, stream), RECORDED).toHaveLength(1);
  const live = await goLiveWith(page, {});
  await page.waitForTimeout(8_000);
  await strip.getByRole("button", { name: "Stop streaming" }).click();
  await expect.poll(() => recordings(page, stream), RECORDED).toHaveLength(2);
  const [second, first] = await recordings(page, stream);
  for (const [recording, from] of [
    [first, wentLive],
    [second, live],
  ] as const) {
    // Named by when the encoders began, which is before anyone could find the stream.
    const named = namedAt(recording) - from;
    expect(named).toBeGreaterThan(-20_000);
    expect(named).toBeLessThan(1_000);
    // It starts with the first picture it has. The recorder looks for a stream once a second.
    expect(Date.parse(recording.started_at) - from).toBeLessThan(3_000);
  }
  expect(first.duration_ms).toBeGreaterThan(lasted - 3_000);
  const kept = await (await page.request.get(first.playlist)).text();
  expect(kept).toMatch(/CODECS="avc[13]\.[0-9a-f]{6},(mp4a\.40\.2|opus)",RESOLUTION=1280x720/i);
  await viewer.goto(`${control.webUrl}/?broadcast=${stream}&recording=${first.id}`);
  await expectMoving(viewer, 1280);
});

/** Shares a screen, picks a scene and lays the chat and alerts over it, as every viewer sees it. */
async function addToPicture(page: Page, viewers: Page[]): Promise<void> {
  const [, hls] = viewers;
  const strip = page.getByRole("region", { name: "Stream from this browser" });
  const soon = { timeout: 30_000, intervals: [250] };
  const everyone = (check: (viewer: Page) => Promise<void>) => Promise.all(viewers.map(check));

  // The screen fills the picture, with the camera in its corner, and its sound is heard.
  const isBlue = () =>
    everyone((each) =>
      expect
        .poll(async () => distance((await look(each, MIDDLE)).mean, [0, 0, 255]), soon)
        .toBeLessThan(90),
    );
  await expect.poll(() => tone(hls), soon).toBeLessThan(-50);
  await strip.getByRole("button", { name: "Share your screen" }).click();
  await isBlue();
  await everyone(async (each) => {
    expect(distance((await look(each, CAMERA)).mean, [0, 0, 255])).toBeGreaterThan(90);
  });
  await expect.poll(() => tone(hls), soon).toBeGreaterThan(-40);
  await strip.getByLabel("Volume of your screen").fill("0");
  await expect.poll(() => tone(hls), soon).toBeLessThan(-50);

  // A scene covers all of it, and is the channel's scene everywhere.
  await strip.getByRole("button", { name: "Be Right Back" }).click();
  await everyone((each) =>
    expect
      .poll(async () => distance((await look(each, CAMERA)).mean, [22, 36, 60]), soon)
      .toBeLessThan(25),
  );
  const presentation = await page.request.get(`${control.webUrl}/api/channel/presentation`);
  expect((await presentation.json()).screen).toBe("brb");

  // The chat and alerts are light on the dark scene.
  for (const area of [CHAT, ALERTS])
    await everyone(async (each) => {
      expect((await look(each, area)).brightest).toBeLessThan(100);
    });
  await strip.getByLabel("Chat", { exact: true }).check();
  const chat = await page.context().newPage();
  await chat.goto(`${control.webUrl}/chat.html?broadcast=${golive.stream}`);
  await chat.getByLabel("Message", { exact: true }).fill("Hello from the chat");
  await chat.getByRole("button", { name: "Send" }).click();
  await everyone((each) =>
    expect.poll(async () => (await look(each, CHAT)).brightest, soon).toBeGreaterThan(150),
  );
  await chat.close();
  await strip.getByLabel("Alerts", { exact: true }).check();
  // One sent before the desk has joined the channel's events is not shown.
  await expect(async () => {
    const sent = await page.evaluate(async () => {
      const headers = { "Content-Type": "application/json" };
      const body = JSON.stringify({ type: "follow" });
      return (await fetch("/api/channel/alerts/test", { method: "POST", headers, body })).status;
    });
    expect(sent).toBeLessThan(300);
    await everyone((each) =>
      expect
        .poll(async () => (await look(each, ALERTS)).brightest, { ...soon, timeout: 12_000 })
        .toBeGreaterThan(150),
    );
  }).toPass({ timeout: 60_000 });

  await strip.getByLabel("Chat", { exact: true }).uncheck();
  await strip.getByLabel("Alerts", { exact: true }).uncheck();
  await strip.getByRole("button", { name: "Live video" }).click();
  await isBlue();
  await strip.getByRole("button", { name: "Stop sharing your screen" }).click();
  await everyone((each) =>
    expect
      .poll(async () => distance((await look(each, MIDDLE)).mean, [0, 0, 255]), soon)
      .toBeGreaterThan(90),
  );
}

test("a slow connection lowers the quality, a dropped one comes back, and a sign-out ends it", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const { stream } = slowlive;
  const proxy = slowProxy(slowlive.proxyPort, ports.relay);
  try {
    const recorder = record(stream, children);
    startPackager(slowlive.env, stream);
    await signUpStreamer(page, slowlive.owner);
    // The streamer's connection goes through the proxy. The viewers' do not.
    await page.route("**/api/channel/publish", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      // The control API reads this header, which a request made from here does not have.
      const headers = { ...route.request().headers(), "sec-fetch-site": "same-origin" };
      const response = await route.fetch({ headers });
      const json = await response.json();
      if (json.relay_url) json.relay_url = `http://127.0.0.1:${slowlive.proxyPort}`;
      await route.fulfill({ response, json });
    });
    await goLiveWith(page, {});
    const strip = page.getByRole("region", { name: "Stream from this browser" });
    const quality = strip.locator(".hint").first();
    const viewer = await browser.newPage();
    const delays = delaysOf(viewer);
    await viewer.goto(`${control.webUrl}/?broadcast=${stream}`);
    await expectPlaying(viewer, 1280, 720);
    const hls = await watchHls(browser, slowlive);
    await expect.poll(() => size(hls), { timeout: 60_000 }).toEqual([1280, 720]);
    await expect.poll(recorder.started, { message: recorder.log() }).toBe(true);
    await page.waitForTimeout(5_000);
    const usual = { from: Date.now(), bytes: await soundBytes(hls) };
    const before = { quality: await quality.textContent(), kbps: await proxy.measure(10_000) };

    proxy.limit(1_300);
    const heard = await soundBytes(hls);
    const slowed = Date.now();
    await expect(strip.getByText(/Your connection is too slow for the quality/)).toBeVisible({
      timeout: 60_000,
    });
    const noticed = Date.now() - slowed;
    await expect(quality).toContainText(/[43][86]0p/, { timeout: 60_000 });
    const lowered = Date.now() - slowed;
    await page.waitForTimeout(10_000);
    await measureStill(viewer);
    const after = { quality: await quality.textContent(), kbps: await proxy.measure(10_000) };
    const still = longest(await whatWasSeen(viewer));
    const sound = (await soundBytes(hls)) - heard;
    // Against as long at the rate before it slowed. A rough figure: silence takes fewer bytes.
    const share = sound / (((heard - usual.bytes) / (slowed - usual.from)) * (Date.now() - slowed));
    // The player sends what it saw every 10 s.
    await page.waitForTimeout(10_000);
    const behind = [
      delays(0, slowed),
      delays(slowed, slowed + lowered + 10_000),
      delays(slowed + lowered + 10_000),
    ];
    const summary = `${before.quality}, ${before.kbps} kbit/s on the wire; at 1300 kbit/s told after ${noticed} ms and a smaller picture after ${lowered} ms; then ${after.quality}, ${after.kbps} kbit/s on the wire, and at most ${still} ms of still picture. The viewer was behind by ${behind.join(", then ")}. LL-HLS had roughly ${Math.round(share * 100)}% of the sound`;
    test.info().annotations.push({ type: "golive", description: summary });
    console.log(`golive: ${summary}`);
    expect(after.kbps).toBeLessThan(1_300);
    // Many pictures go missing while the connection is too slow, and only moments of the sound.
    expect(share).toBeGreaterThan(0.7);
    // Every viewer has the smaller picture, moving, and none had to come back for it.
    const width = () =>
      viewer
        .locator("#player")
        .evaluate((p) => p.querySelector("canvas")?.width ?? p.querySelector("video")?.videoWidth);
    await expect.poll(width, { timeout: 30_000 }).toBeLessThan(900);
    await expect.poll(async () => (await size(hls))[0], { timeout: 30_000 }).toBeLessThan(900);
    await expectMoving(hls);

    // The slow connection drops for two seconds. Both viewers' pictures go on by themselves, over
    // LL-HLS once the packager has the stream again.
    const viewers = [viewer, hls];
    await Promise.all(viewers.map(measureStill));
    proxy.drop(2_000);
    await expect(strip.getByText("Connecting again…")).toBeVisible();
    await expect(strip.getByText("Live from this browser")).toBeVisible({ timeout: 30_000 });
    await viewer.waitForTimeout(20_000);
    const dropped = (await Promise.all(viewers.map(whatWasSeen))).map(longest);
    await Promise.all(viewers.map(measureStill));
    await viewer.waitForTimeout(5_000);
    const again = (await Promise.all(viewers.map(whatWasSeen))).map(longest);
    const drop = `after a drop of 2 s the picture stood still for ${dropped[0]} ms over MoQ and ${dropped[1]} ms over LL-HLS, and later for at most ${again[0]} and ${again[1]} ms`;
    test.info().annotations.push({ type: "golive", description: drop });
    console.log(`golive: ${drop}`);
    expect(again[0]).toBeLessThan(1_500);
    expect(again[1]).toBeLessThan(2_000);

    // Signed out in another tab, the stream gets no new token and ends.
    const signedOut = await page.request.post(`${control.webUrl}/api/auth/sign-out`);
    expect(signedOut.status()).toBe(204);
    await expect(strip.getByRole("alert")).toContainText("You signed out", { timeout: 30_000 });
    await expect(viewer.getByRole("region", { name: "Offline" })).toBeVisible({ timeout: 40_000 });

    // The recorder kept both sizes, and one recording plays through the change.
    await expect.poll(() => recordings(viewer, stream), RECORDED).toHaveLength(1);
    const [recording] = await recordings(viewer, stream);
    await viewer.goto(`${control.webUrl}/?broadcast=${stream}&recording=${recording.id}`);
    await expectMoving(viewer, 1280);
    await viewer.locator("video").evaluate((video: HTMLVideoElement) => {
      video.currentTime = video.duration - 6;
    });
    await expect.poll(async () => (await size(viewer))[0], { timeout: 30_000 }).toBeLessThan(900);
    await expectMoving(viewer);
  } finally {
    proxy.close();
  }
});

/**
 * Makes the page read copies of its camera tracks, as Safari does: a copy stays on when the track
 * is turned off. `loseCamera` ends the last one, as unplugging the camera does.
 */
function copyCamera(): void {
  const page = window as unknown as {
    MediaStreamTrackProcessor: new (init: { track: MediaStreamTrack }) => object;
  };
  const Processor = page.MediaStreamTrackProcessor;
  page.MediaStreamTrackProcessor = class {
    constructor({ track }: { track: MediaStreamTrack }) {
      const copy = track.clone();
      track.addEventListener("ended", () => copy.stop());
      window.loseCamera = () => {
        track.stop();
        track.dispatchEvent(new Event("ended"));
      };
      // biome-ignore lint/correctness/noConstructorReturn: it stands in for the browser's own.
      return new Processor({ track: copy });
    }
  };
}

/** Stands in for the browser's choice of a screen: a blue one with a tone of 3000 Hz. */
function blueScreen(): void {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 720 });
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.fillStyle = "blue";
    // A canvas gives a picture when something is drawn.
    setInterval(() => context.fillRect(0, 0, 1280, 720), 100);
    const audio = new AudioContext();
    const out = audio.createMediaStreamDestination();
    const tone = new OscillatorNode(audio, { frequency: 3000 });
    tone.connect(out);
    tone.start();
    return new MediaStream([...canvas.captureStream().getTracks(), ...out.stream.getTracks()]);
  };
}

const RECORDED = { timeout: 90_000, intervals: [1_000] };

interface Recording {
  id: string;
  started_at: string;
  duration_ms: number;
  playlist: string;
}

/** The time in a recording's name, such as 20261205T211135.123456Z. */
const namedAt = ({ id }: Recording) =>
  Date.parse(id.replace(/^(....)(..)(..T..)(..)(..\....).*$/, "$1-$2-$3:$4:$5Z"));

/** The channel's finished recordings, newest first. */
async function recordings(page: Page, stream: string): Promise<Recording[]> {
  const response = await page.request.get(`${control.webUrl}/api/vods?broadcast=${stream}`);
  return response.ok() ? (await response.json()).recordings : [];
}

/** Goes live through the dialog, with what it offers and this title. Returns when it was live. */
async function goLiveWith(page: Page, { title }: { title?: string }): Promise<number> {
  await page.getByRole("button", { name: "Go live from this browser" }).click();
  const dialog = page.getByRole("dialog", { name: "Before you go live" });
  const go = dialog.getByRole("button", { name: "Go live", exact: true });
  await expect(go).toBeEnabled({ timeout: 20_000 });
  await expect(dialog.getByLabel("Camera", { exact: true })).not.toHaveValue("");
  if (title) await dialog.getByLabel("Stream title").fill(title);
  await go.click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(page.getByText("Live from this browser", { exact: true })).toBeVisible();
  return Date.now();
}

/** The page's connections to the relay, as it opens them. */
function relaySockets(page: Page): string[] {
  const opened: string[] = [];
  page.on("websocket", (socket) => {
    const { host } = new URL(socket.url());
    if (host === new URL(relayUrl).host) opened.push(host);
  });
  return opened;
}

/** How far behind live the page's player says it is between two times: at most, and at the end. */
function delaysOf(page: Page): (from: number, to?: number) => string {
  const seen: { type: string; t: number; ms: number; tier: string }[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/qoe")) seen.push(...(request.postDataJSON()?.events ?? []));
  });
  return (from, to = Number.POSITIVE_INFINITY) => {
    const then = seen.filter(({ type, t }) => type === "latency" && t >= from && t < to);
    const most = Math.round(Math.max(0, ...then.map(({ ms }) => ms)));
    const last = Math.round(then.at(-1)?.ms ?? Number.NaN);
    return `${most} ms, ${last} ms at the end (${[...new Set(then.map(({ tier }) => tier))].join(" and ")})`;
  };
}

/** The page's requests for a publish token. */
function tokenRequests(page: Page): number[] {
  const at: number[] = [];
  page.on("requestfinished", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/channel/publish"))
      at.push(Date.now());
  });
  return at;
}

function startPackager(env: Record<string, string>, stream: string): void {
  children.push(
    spawn(file("../../services/packager/packager.sh"), [`${stream}:source-only`], {
      env: {
        ...process.env,
        RELAY_URL: relayUrl,
        RELAY_SIGNING_KEY: relayAuth.signingKey,
        ...env,
      },
      stdio: ["ignore", "inherit", "inherit"],
    }),
  );
}

/** Opens the watch page in a browser without WebCodecs, where the player uses LL-HLS. */
async function watchHls(
  browser: Browser,
  { stream, url }: { stream: string; url: string },
): Promise<Page> {
  await expect
    .poll(async () => (await fetch(url).catch(() => undefined))?.status, { timeout: 60_000 })
    .toBe(200);
  const page = await browser.newPage();
  await page.addInitScript(() => Reflect.deleteProperty(window, "VideoDecoder"));
  // The control API of the tests does not know where this packager listens.
  await page.route("**/api/session?**", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), hls_url: url } });
  });
  await page.goto(`${control.webUrl}/?broadcast=${stream}`);
  return page;
}

const size = (page: Page) =>
  page.locator("video").evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight]);

const soundBytes = (page: Page) =>
  page
    .locator("video")
    .evaluate(
      (v) => (v as unknown as { webkitAudioDecodedByteCount: number }).webkitAudioDecodedByteCount,
    );

/** Expects the page's video to play on, at this width if one is given. */
async function expectMoving(page: Page, width?: number): Promise<void> {
  const video = page.locator("video");
  if (width) await expect(video).toHaveJSProperty("videoWidth", width, { timeout: 30_000 });
  const at = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  const from = await at();
  await expect.poll(at, { timeout: 20_000 }).toBeGreaterThan(from + 1);
}

/** A part of the picture, from its top left corner, as parts of its size. */
type Area = { x: number; y: number; width: number; height: number };
const WHOLE: Area = { x: 0, y: 0, width: 1, height: 1 };
const MIDDLE: Area = { x: 0.3, y: 0.3, width: 0.3, height: 0.3 };
/** Inside the camera's corner while a screen is shared. */
const CAMERA: Area = { x: 0.78, y: 0.78, width: 0.18, height: 0.18 };
const CHAT: Area = { x: 0.01, y: 0.64, width: 0.35, height: 0.35 };
const ALERTS: Area = { x: 0.63, y: 0.03, width: 0.36, height: 0.1 };

type Color = [red: number, green: number, blue: number];

/** The page's picture there: its mean colour, and how light its lightest pixel is, up to 255. */
const look = (page: Page, area: Area) =>
  page.evaluate(
    ({ x, y, width, height }) =>
      new Promise<{ mean: Color; brightest: number }>((resolve, reject) =>
        requestAnimationFrame(() => {
          const size = { width: 640, height: 360 };
          const context = Object.assign(document.createElement("canvas"), size).getContext("2d");
          const picture = document.querySelector<HTMLCanvasElement | HTMLVideoElement>(
            "#player canvas, video",
          );
          if (!context || !picture) return reject(new Error("no picture"));
          context.drawImage(picture, 0, 0, 640, 360);
          const { data } = context.getImageData(640 * x, 360 * y, 640 * width, 360 * height);
          const sum: Color = [0, 0, 0];
          let brightest = 0;
          for (let i = 0; i < data.length; i += 4) {
            const color = data.subarray(i, i + 3);
            for (const part of [0, 1, 2]) sum[part] += color[part];
            brightest = Math.max(brightest, (color[0] + color[1] + color[2]) / 3);
          }
          const mean = sum.map((total) => total / (data.length / 4)) as Color;
          resolve({ mean, brightest });
        }),
      ),
    area,
  );

/** How light the page's picture is, from 0 to 255. */
async function brightness(page: Page): Promise<number> {
  const { mean } = await look(page, WHOLE);
  return (mean[0] + mean[1] + mean[2]) / 3;
}

const distance = (a: Color, b: Color) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * How loud the page's video was at 3000 Hz at most in two seconds, in decibels. Its own volume does
 * not count. Not a number if the video stood still, which is silent too.
 */
const tone = (page: Page) =>
  page.locator("video").evaluate(async (video) => {
    const { captureStream } = video as unknown as { captureStream: () => MediaStream };
    const context = new AudioContext();
    const analyser = new AnalyserNode(context, { fftSize: 2048 });
    const sound = new MediaStream(captureStream.call(video).getAudioTracks());
    context.createMediaStreamSource(sound).connect(analyser);
    const levels = new Float32Array(analyser.frequencyBinCount);
    const from = (video as HTMLVideoElement).currentTime;
    let loudest = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      analyser.getFloatFrequencyData(levels);
      loudest = Math.max(loudest, levels[Math.round((3000 * 2048) / context.sampleRate)]);
    }
    await context.close();
    return (video as HTMLVideoElement).currentTime > from + 1 ? loudest : Number.NaN;
  });

const longest = ({ stills }: Watched) => Math.max(0, ...stills.map(({ ms }) => ms));

/** Starts to note, in `window.watched`, when the page's picture stands still. */
async function measureStill(page: Page): Promise<void> {
  await page.evaluate(() => {
    const small = Object.assign(document.createElement("canvas"), { width: 32, height: 18 });
    const context = small.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("no canvas");
    let last = "";
    const watched: Watched = { pictures: 0, changed: Date.now(), stills: [] };
    window.watched = watched;
    const look = () => {
      // Another measurement has begun.
      if (window.watched !== watched) return;
      const picture = document.querySelector<HTMLCanvasElement | HTMLVideoElement>(
        "#player canvas, video",
      );
      if (picture) context.drawImage(picture, 0, 0, 32, 18);
      const now = context.getImageData(0, 0, 32, 18).data.join();
      if (now !== last) {
        const ms = Date.now() - watched.changed;
        if (ms > 100) watched.stills.push({ from: watched.changed, ms });
        watched.pictures++;
        watched.changed = Date.now();
      }
      last = now;
      requestAnimationFrame(look);
    };
    look();
  });
}

/** What `measureStill` has noted. A picture that still stands counts, and so does a page that
 * stopped looking: without that, a measurement that never ran would look like a perfect one. */
function whatWasSeen(page: Page): Promise<Watched> {
  return page.evaluate(() => {
    const { pictures, changed, stills } = window.watched;
    const ms = Date.now() - changed;
    return { pictures, changed, stills: ms > 100 ? [...stills, { from: changed, ms }] : stills };
  });
}

/** Passes TCP on to `target`, at no more than a limit in kbit/s from the client. */
function slowProxy(port: number, target: number) {
  let limit = Number.POSITIVE_INFINITY;
  let refusing = 0;
  let passed = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    if (Date.now() < refusing) return client.destroy();
    const upstream = net.connect(target, "127.0.0.1");
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    upstream.pipe(client);
    client.on("data", (data) => {
      passed += data.length;
      upstream.write(data);
      if (limit === Number.POSITIVE_INFINITY) return;
      // Reading no further makes the browser hold the rest, as a slow line does.
      client.pause();
      setTimeout(() => client.resume(), (data.length * 8) / limit);
    });
  });
  server.listen(port, "127.0.0.1");
  /** Cuts every connection, and refuses new ones for `ms`. */
  const drop = (ms = 0) => {
    refusing = Date.now() + ms;
    for (const socket of sockets) socket.destroy();
  };
  return {
    drop,
    limit(kbps: number) {
      limit = kbps;
    },
    /** What the client sends over the next `ms`, in kbit/s. */
    async measure(ms: number): Promise<number> {
      const from = passed;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return Math.round(((passed - from) * 8) / ms);
    },
    close() {
      drop();
      server.close();
    },
  };
}
