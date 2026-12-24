// "Before you go live" on the producer desk (#759, #791): what the dialog asks and what it says when
// the camera, the browser or the server refuses. e2e/golive.spec.ts streams for real.
import type { Page } from "@playwright/test";
import { chatSocket, expect, test } from "./api.ts";

interface Answer {
  status: number;
  json: unknown;
}

type Others = (path: string, body: unknown) => Answer | undefined;
const noScene: Others = (path) =>
  path === "/api/channel/presentation" ? { status: 200, json: {} } : undefined;

/**
 * Opens the desk as a streamer. `publish` answers each request to go live, whose bodies come back,
 * and `others` those that have no answer here.
 */
async function desk(page: Page, publish: (body: unknown) => Answer, others = noScene) {
  const asked: unknown[] = [];
  const saved: unknown[] = [];
  let info = { title: "Old", category: "Music", tags: [], language: "", mature: false };
  await chatSocket(page, {});
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    if (path === "/api/channels/alice/info") {
      if (method === "PUT") {
        info = route.request().postDataJSON();
        saved.push(info);
      }
      return route.fulfill({ json: info });
    }
    if (path === "/api/channel/publish" && method === "POST") {
      const body = route.request().postDataJSON();
      asked.push(body);
      return route.fulfill(publish(body));
    }
    const body = method === "POST" ? route.request().postDataJSON() : undefined;
    return route.fulfill(others(path, body) ?? { status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk");
  await page.getByRole("button", { name: "Go live from this browser" }).click();
  return { dialog: page.getByRole("dialog", { name: "Before you go live" }), asked, saved };
}

/**
 * A browser with H.264, whose camera is a canvas and is refused while `window.refused` names why.
 * `window.wanted` has the last that was asked of each device.
 */
function fakeBrowser(refused: string) {
  Object.assign(window, { refused, wanted: {} });
  Object.assign(globalThis, {
    VideoEncoder: { isConfigSupported: async () => ({ supported: true }) },
    AudioEncoder: { isConfigSupported: async () => ({ supported: true }) },
  });
  const devices = Object.assign(new EventTarget(), {
    // Read by livekit-client as it loads in Firefox.
    getSupportedConstraints: () => ({ autoGainControl: true }),
    enumerateDevices: async () => [
      { deviceId: "cam", kind: "videoinput", label: "Desk camera" },
      { deviceId: "mic", kind: "audioinput", label: "Desk microphone" },
    ],
    getUserMedia: async (wanted: MediaStreamConstraints) => {
      const { refused, wanted: last } = window as unknown as { refused: string; wanted: object };
      Object.assign(last, wanted.video ? { video: wanted.video } : { audio: wanted.audio });
      if (refused) throw new DOMException("refused", refused);
      if (!wanted.video) return new AudioContext().createMediaStreamDestination().stream;
      const canvas = document.createElement("canvas");
      canvas.getContext("2d")?.fillRect(0, 0, 1, 1);
      return canvas.captureStream(30);
    },
  });
  Object.defineProperty(navigator, "mediaDevices", { value: devices });
}

/** Makes the devices wait before they answer, from the start and after each `hold`. */
function slowDevices() {
  const devices = navigator.mediaDevices;
  const open = devices.getUserMedia;
  let ready: Promise<void>;
  const hold = () => {
    ready = new Promise((resolve) => Object.assign(window, { letGo: resolve }));
  };
  hold();
  Object.assign(window, { hold });
  devices.getUserMedia = async (wanted) => {
    await ready;
    return open(wanted);
  };
}

const never = () => ({ status: 500, json: { error: "not expected" } });

test("a blocked camera says how to allow it, and nothing goes live", async ({ page }) => {
  await page.addInitScript(fakeBrowser, "NotAllowedError");
  const { dialog, asked } = await desk(page, never);
  await expect(dialog.getByText(/camera and microphone are blocked.*site settings/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Go live" })).toBeDisabled();
  await page.evaluate(() => Object.assign(window, { refused: "NotFoundError" }));
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByText(/No camera or microphone was found/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Go live" })).toBeDisabled();
  expect(asked).toEqual([]);
});

test("a browser that cannot encode H.264 is pointed to streaming software", async ({ page }) => {
  await page.addInitScript(() => {
    const devices = { getUserMedia: () => {}, getSupportedConstraints: () => ({}) };
    Object.defineProperty(navigator, "mediaDevices", { value: devices });
    Object.assign(globalThis, {
      VideoEncoder: { isConfigSupported: async () => ({ supported: false }) },
      AudioEncoder: {},
    });
  });
  const { dialog } = await desk(page, never);
  await expect(dialog.getByRole("alert")).toContainText("cannot encode H.264");
  await expect(dialog.getByRole("button", { name: "Go live" })).toHaveCount(0);
  await dialog.getByRole("link", { name: "stream key and server address" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Stream key" })).toBeVisible();
});

test("the dialog explains each quality and saves the title before the server refuses a channel without a slot", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "needs a camera made of a canvas");
  await page.addInitScript(fakeBrowser, "");
  const refusal = "Streaming is not set up for your channel yet.";
  const { dialog, asked, saved } = await desk(page, () => ({
    status: 403,
    json: { error: refusal },
  }));
  await expect(dialog.getByLabel("Camera", { exact: true })).toContainText("Desk camera");
  await expect(dialog.getByLabel("Microphone", { exact: true })).toContainText("Desk microphone");
  await expect(dialog.getByLabel("Size")).toHaveValue("720");
  await expect(dialog.getByLabel("Bitrate")).toHaveValue("2500");
  await expect(dialog.getByText(/about 4 Mbit\/s of upload/)).toBeVisible();
  await dialog.getByLabel("Size").selectOption("1080");
  await expect(dialog.getByLabel("Bitrate")).toHaveValue("4500");
  await expect(dialog.getByText(/fast computer/)).toBeVisible();
  // What the streamer picks is what the browser is asked for.
  const wanted = () => page.evaluate(() => (window as unknown as { wanted: object }).wanted);
  await dialog.getByLabel("Frames a second").selectOption("60");
  await expect.poll(wanted).toMatchObject({
    video: { width: 1920, height: 1080, frameRate: 60 },
    audio: { noiseSuppression: true, echoCancellation: true },
  });
  await dialog.getByLabel(/noise/i).uncheck();
  await expect
    .poll(wanted)
    .toMatchObject({ audio: { noiseSuppression: false, echoCancellation: true } });
  await dialog.getByLabel(/echo/i).uncheck();
  await expect
    .poll(wanted)
    .toMatchObject({ audio: { noiseSuppression: false, echoCancellation: false } });
  await dialog.getByLabel("Stream title").fill("Morning coffee");
  await dialog.getByRole("button", { name: "Go live" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(refusal);
  await expect(dialog.getByRole("button", { name: "Go live" })).toBeEnabled();
  expect(asked).toEqual([{ take_over: false }]);
  expect(saved).toMatchObject([{ title: "Morning coffee", category: "Music" }]);
});

test("the dialog shows the channel's scene and switches it, whatever the server says", async ({
  page,
}) => {
  await page.addInitScript(fakeBrowser, "NotFoundError");
  const commands: unknown[] = [];
  let screen = "starting";
  let refused = false;
  const { dialog } = await desk(page, never, (path, body) => {
    if (path === "/api/channel/presentation") return { status: 200, json: { screen } };
    if (path !== "/api/channels/alice/commands") return;
    commands.push(body);
    if (refused) return { status: 422, json: { error: "Channel events are unavailable." } };
    screen = (body as { value: string }).value;
    return { status: 200, json: {} };
  });
  const scenes = dialog.getByRole("group", { name: "Scene" });
  const shown = scenes.getByRole("button", { pressed: true });
  await expect(shown).toHaveText("Starting Soon");
  await scenes.getByRole("button", { name: "Be Right Back" }).click();
  await expect(shown).toHaveText("Be Right Back");
  await expect.poll(() => commands).toEqual([{ action: "scene", value: "brb" }]);

  refused = true;
  await scenes.getByRole("button", { name: "Live video" }).click();
  await expect(scenes.getByRole("alert")).toHaveText(
    "Your stream from this browser shows “Live video”. Other sources do not: Channel events are unavailable.",
  );
  await expect(shown).toHaveText("Live video");
});

test("nothing goes live while the channel's scene is unknown", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "needs a camera made of a canvas");
  await page.addInitScript(fakeBrowser, "");
  const { dialog, asked } = await desk(page, never, () => undefined);
  await dialog.getByRole("button", { name: "Go live" }).click();
  await expect(dialog.getByRole("alert")).toContainText("scene could not be read");
  expect(asked).toEqual([]);
});

test("a browser whose picture stops in a hidden page says so", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "differs from Safari here");
  await page.addInitScript(fakeBrowser, "NotFoundError");
  const { dialog } = await desk(page, never);
  await expect(dialog.getByText(/No camera or microphone was found/)).toBeVisible();
  const note = dialog.getByText(/stops your picture while this page is not in view/);
  await expect(note).toHaveCount(browserName === "firefox" ? 1 : 0);
});

test("Go live waits for a device that starts again, and a choice made meanwhile counts", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "needs a camera made of a canvas");
  await page.addInitScript(fakeBrowser, "");
  await page.addInitScript(slowDevices);
  const { dialog } = await desk(page, never);
  const go = dialog.getByRole("button", { name: "Go live" });
  const call = (name: "hold" | "letGo") =>
    page.evaluate((name) => (window as unknown as Record<string, () => void>)[name](), name);
  const height = () =>
    page.evaluate(
      () => (window as unknown as { wanted: { video?: { height: number } } }).wanted.video?.height,
    );
  await dialog.getByLabel("Size").selectOption("1080");
  await call("letGo");
  await expect.poll(height).toBe(1080);
  await expect(go).toBeEnabled();

  await call("hold");
  await dialog.getByLabel("Size").selectOption("480");
  await expect(go).toBeDisabled();
  await expect(dialog.getByText("Starting your device…")).toBeVisible();
  await dialog.getByLabel("Size").selectOption("720");
  await call("letGo");
  await expect(go).toBeEnabled();
  expect(await height()).toBe(720);
});

test("a channel that is live already is replaced only when the streamer says so", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "needs a camera made of a canvas");
  await page.addInitScript(fakeBrowser, "");
  const { dialog, asked } = await desk(page, (body) =>
    (body as { take_over: boolean }).take_over
      ? { status: 503, json: { error: "Going live is unavailable. Try again." } }
      : { status: 409, json: { error: "live", live: true } },
  );
  await dialog.getByRole("button", { name: "Go live" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Your channel is live already");
  await expect(dialog.getByRole("alert")).toContainText("A stream from another browser ends.");
  expect(asked).toEqual([{ take_over: false }]);
  await dialog.getByRole("button", { name: "Replace it with this camera" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Going live is unavailable");
  expect(asked).toEqual([{ take_over: false }, { take_over: true }]);
  await dialog.getByRole("button", { name: "Go live" }).click();
  await dialog.getByRole("button", { name: "Keep the other stream" }).click();
  await expect(dialog).toBeHidden();
  expect(asked).toHaveLength(3);
});
