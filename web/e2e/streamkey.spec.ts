// Stream keys end to end: a streamer makes a key on the account page and replaces it,
// then publishes over SRT, RTMP and WHIP with no key, the replaced key and the current
// key. Only the current key goes live.
import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { expectPlaying } from "./player.ts";
import { control, keyed, slot, subscribeUrl } from "./stack.ts";
import { publishRtmp, publishSrt, signUpStreamer } from "./streamer.ts";

const moq = process.env.MOQ_BIN ?? fileURLToPath(new URL("../../.tools/bin/moq", import.meta.url));
const children: ChildProcess[] = [];

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
});

test.afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGINT");
});

test("only the current stream key publishes, over SRT, RTMP and WHIP", async ({
  context,
  page,
}) => {
  test.setTimeout(180_000);
  const [replaced, current] = await makeKeys(page);
  const watched = subscribe(keyed.name);

  // SRT: the gateway rejects the handshake, so ffmpeg gives up at once.
  for (const key of ["", replaced]) {
    await expectRefused(
      publish(publishSrt(keyed.srtUrl(key))),
      `SRT with key "${key && "replaced"}"`,
    );
  }
  expect(watched.bytes()).toBe(0);

  const ffmpeg = publish(publishSrt(keyed.srtUrl(current)));
  await expect.poll(watched.bytes).toBeGreaterThan(50_000);
  ffmpeg.kill("SIGINT");
  await expectEnded(watched.process);

  // RTMP: the gateway answers the publish with an error status.
  const rtmpWatched = subscribe(keyed.name);
  for (const key of ["", replaced]) {
    await expectRefused(
      publish(publishRtmp(keyed.rtmpUrl(key))),
      `RTMP with key "${key && "replaced"}"`,
    );
  }
  expect(rtmpWatched.bytes()).toBe(0);

  const rtmp = publish(publishRtmp(keyed.rtmpUrl(current)));
  const viewer = await context.newPage();
  await viewer.goto(`/?broadcast=${keyed.name}`);
  await expectPlaying(viewer, 640, 360);
  await expect.poll(rtmpWatched.bytes).toBeGreaterThan(50_000);
  await viewer.close();
  rtmp.kill("SIGINT");
  await expectEnded(rtmpWatched.process);

  // WHIP: a refused offer gets 401 and no session.
  const streamer = await context.newPage();
  await streamer.goto("/?broadcast=none.hang");
  expect(await offerWhip(streamer, "")).toBe(401);
  expect(await offerWhip(streamer, replaced)).toBe(401);
  expect(await offerWhip(streamer, current)).toBe(201);
  const whipWatched = subscribe(keyed.name);
  await expect.poll(whipWatched.bytes, { timeout: 20_000 }).toBeGreaterThan(20_000);
  await streamer.close();
});

test("a new key and the server addresses of the streamer's slot have Copy buttons", async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signUpStreamer(page, slot.owner);
  const section = page.getByRole("region", { name: "Stream key" });
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());

  // The addresses are there before there is a key, hold no key, and say where they work.
  const srt = section.getByRole("textbox", { name: "SRT server", exact: true });
  const rtmp = section.getByRole("textbox", { name: "RTMP server", exact: true });
  await expect(srt).toHaveValue(slot.srt);
  await expect(rtmp).toHaveValue(slot.rtmp);
  await expect(section).toContainText("work only from the local network");
  await expect(srt).not.toHaveClass(/rr-block/);

  await section.getByRole("button", { name: "Copy SRT server" }).click();
  await expect(section.getByRole("button", { name: "Copied SRT server" })).toHaveText("Copied");
  expect(await clipboard()).toBe(slot.srt);
  await expect(section.getByRole("button", { name: "Copy SRT server" })).toHaveText("Copy");
  await section.getByRole("button", { name: "Copy RTMP server" }).click();
  expect(await clipboard()).toBe(slot.rtmp);

  // A new key has its own Copy button, and the SRT address with the key; both stay out of
  // analytics replays.
  await section.getByRole("button", { name: "Make a stream key" }).click();
  const key = section.getByRole("textbox", { name: "New key, shown only now" });
  await expect(key).not.toHaveValue("");
  const value = await key.inputValue();
  await expect(key).toHaveClass(/rr-block/);
  await section.getByRole("button", { name: "Copy New key, shown only now" }).click();
  expect(await clipboard()).toBe(value);
  const withKey = section.getByRole("textbox", { name: "SRT address with your new key" });
  await expect(withKey).toHaveValue(`${slot.srt}?streamid=${value}`);
  await expect(withKey).toHaveClass(/rr-block/);
  await section.getByRole("button", { name: "Copy SRT address with your new key" }).click();
  expect(await clipboard()).toBe(`${slot.srt}?streamid=${value}`);

  // The key is not in what the server sends again, and the key's address goes with it.
  await section.getByRole("button", { name: "Hide the key" }).click();
  await expect(withKey).toBeHidden();
  await expect(srt).toHaveValue(slot.srt);

  // When the clipboard refuses, the text is selected so it can be copied by hand.
  await page.evaluate(() => {
    Clipboard.prototype.writeText = () => Promise.reject(new DOMException("no", "NotAllowedError"));
  });
  await section.getByRole("button", { name: "Copy SRT server" }).click();
  await expect(section).toContainText("Copying did not work");
  await expect(srt).toBeFocused();
  expect(
    await srt.evaluate((input: HTMLInputElement) =>
      input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0),
    ),
  ).toBe(slot.srt);
});

test("a streamer without a slot is told ingest is not set up for them", async ({ page }) => {
  await signUpStreamer(page, "noslot_e2e");
  const section = page.getByRole("region", { name: "Stream key" });
  await expect(section).toContainText("Ingest is not set up for your channel yet");
  await expect(section.getByRole("textbox", { name: "SRT server" })).toHaveCount(0);
  await expect(section.getByRole("textbox", { name: "RTMP server" })).toHaveCount(0);
});

test("Replace asks first, and Cancel keeps the old key", async ({ page, request }) => {
  await signUpStreamer(page, "replace_e2e");
  const section = page.getByRole("region", { name: "Stream key" });
  const dialog = page.getByRole("dialog", { name: "Replace your stream key?" });
  const accepted = async (key: string) =>
    (
      await request.post(`${control.internalUrl}/internal/ingest/authorize`, {
        data: { key },
      })
    ).status();

  // The first key needs no question.
  await section.getByRole("button", { name: "Make a stream key" }).click();
  const value = section.getByRole("textbox", { name: "New key, shown only now" });
  await expect(value).not.toHaveValue("");
  const first = await value.inputValue();
  await expect(dialog).toBeHidden();

  await section.getByRole("button", { name: "Replace the stream key" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("The old key stops working at once");
  await expect(dialog).toContainText("must be given the new key");
  expect(await accepted(first)).toBe(200);

  // Cancel and Escape keep the key.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(value).toHaveValue(first);
  expect(await accepted(first)).toBe(200);
  await section.getByRole("button", { name: "Replace the stream key" }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(value).toHaveValue(first);
  expect(await accepted(first)).toBe(200);

  // Confirming replaces it, and the old key stops at once.
  await section.getByRole("button", { name: "Replace the stream key" }).click();
  await dialog.getByRole("button", { name: "Replace the key", exact: true }).click();
  await expect(value).not.toHaveValue(first);
  await expect(dialog).toBeHidden();
  expect(await accepted(first)).toBe(403);
  expect(await accepted(await value.inputValue())).toBe(200);
});

/** Signs up the stream's owner, makes them a streamer, and makes and replaces a key. */
async function makeKeys(page: Page): Promise<[string, string]> {
  await signUpStreamer(page, keyed.owner);
  const section = page.getByRole("region", { name: "Stream key" });
  await expect(section).toContainText(`no stream key for ${keyed.name}`);
  const value = section.getByRole("textbox", { name: /New key/ });

  await section.getByRole("button", { name: "Make a stream key" }).click();
  await expect(value).not.toHaveValue("");
  const first = await value.inputValue();
  await section.getByRole("button", { name: "Replace the stream key" }).click();
  await section.getByRole("button", { name: "Replace the key", exact: true }).click();
  await expect(value).not.toHaveValue(first);
  const second = await value.inputValue();
  // Reloading shows when the key was made, never the key.
  await page.reload();
  await expect(section).toContainText(`Your key for ${keyed.name} was made`);
  await expect(section.getByRole("textbox", { name: /New key/ })).toBeHidden();
  return [first, second];
}

/** Offers a WHIP stream from the page's camera, as ingest.spec.ts does, and returns the status. */
async function offerWhip(page: Page, key: string): Promise<number> {
  return page.evaluate(
    async ({ whipUrl, key }) => {
      const media = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 360 },
        audio: true,
      });
      const peer = new RTCPeerConnection();
      for (const track of media.getTracks()) {
        const transceiver = peer.addTransceiver(track, { direction: "sendonly" });
        if (track.kind !== "video") continue;
        const video = RTCRtpSender.getCapabilities("video")?.codecs ?? [];
        transceiver.setCodecPreferences(video.filter((c) => c.mimeType === "video/H264"));
      }
      await peer.setLocalDescription(await peer.createOffer());
      await new Promise<void>((resolve) => {
        if (peer.iceGatheringState === "complete") resolve();
        peer.onicegatheringstatechange = () => peer.iceGatheringState === "complete" && resolve();
      });
      const headers: Record<string, string> = { "Content-Type": "application/sdp" };
      if (key) headers.Authorization = `Bearer ${key}`;
      const response = await fetch(whipUrl, {
        method: "POST",
        headers,
        body: peer.localDescription?.sdp,
      });
      if (response.status !== 201) {
        peer.close();
        return response.status;
      }
      await peer.setRemoteDescription({ type: "answer", sdp: await response.text() });
      // Keeps the connection alive after this function returns.
      Object.assign(window, { peer });
      return response.status;
    },
    { whipUrl: keyed.whipUrl, key },
  );
}

/** Subscribes with the moq CLI and counts the bytes of the broadcast until it ends. */
function subscribe(broadcast: string) {
  const child = run(moq, [
    "--connect",
    subscribeUrl(broadcast),
    "--broadcast",
    broadcast,
    "export",
    "ts",
  ]);
  let bytes = 0;
  child.stdout?.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
  });
  return { process: child, bytes: () => bytes };
}

/** Has the test stop the publisher when it ends. */
function publish(ffmpeg: ChildProcess): ChildProcess {
  children.push(ffmpeg);
  return ffmpeg;
}

function run(command: string, args: string[]): ChildProcess {
  // moq refuses to start with an unknown MOQ_* variable in its environment.
  const env = { ...process.env, MOQ_BIN: undefined };
  const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "ignore"] });
  children.push(child);
  return child;
}

/** A refused ffmpeg gives up at once. */
async function expectRefused(ffmpeg: ChildProcess, what: string): Promise<void> {
  await expect.poll(() => ffmpeg.exitCode, { timeout: 10_000 }).not.toBeNull();
  expect(ffmpeg.exitCode, what).not.toBe(0);
}

async function expectEnded(subscriber: ChildProcess): Promise<void> {
  await expect
    .poll(() => subscriber.exitCode ?? subscriber.signalCode, { timeout: 5_000 })
    .not.toBeNull();
}
