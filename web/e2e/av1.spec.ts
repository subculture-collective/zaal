// A ladder with an AV1 rung beside the H.264 one of its size (issue #91): the packager lists
// both, and each engine plays AV1 only in a browser that says it decodes AV1 in hardware.
// ffmpeg publishes the ladder, since the real transcoder needs a newer SVT-AV1 than CI has;
// services/transcode/ladder.e2e.mjs checks that one.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import type { Player } from "../player/index.ts";
import { av1, moq, moqEnv, publishUrl, relayAuth, relayUrl, subscribeUrl } from "./stack.ts";

declare global {
  interface Window {
    av1Probe: Player;
    /** Every codec given to a decoder, by WebCodecs or to Media Source Extensions. */
    decoded: string[];
  }
}

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });
// One stream for all of them.
test.describe.configure({ mode: "serial" });

const ladder = `${av1.stream}/transcode.hang`;
const children: ChildProcess[] = [];

test.beforeAll(async () => {
  test.setTimeout(120_000);
  publish(av1.stream, "-map 0:v -map 1:a -c:v libx264 -b:v 1500k -c:a aac", 540);
  publish(
    ladder,
    // Low delay and a keyframe a second, as the transcoder's AV1 rungs have.
    "-map 0:v -map 0:v -c:v:0 libx264 -b:v:0 800k -c:v:1 libsvtav1 -preset:v:1 12 -crf:v:1 40 " +
      "-svtav1-params:v:1 pred-struct=1",
    360,
  );
  const packager = fileURLToPath(new URL("../../services/packager/packager.sh", import.meta.url));
  children.push(
    spawn(packager, [av1.stream], {
      env: {
        ...process.env,
        RELAY_URL: relayUrl,
        RELAY_SIGNING_KEY: relayAuth.signingKey,
        ...av1.env,
      },
      stdio: ["ignore", "inherit", "inherit"],
    }),
  );
  await expect
    .poll(async () => (await fetch(av1.url).catch(() => undefined))?.text(), { timeout: 90_000 })
    // Each rendition is listed once it plays, whichever comes first.
    .toMatch(/av01.*avc1|avc1.*av01/s);
});

test.afterAll(async () => {
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }),
  );
});

test("the multivariant playlist lists the AV1 rung beside the H.264 ones", async () => {
  const playlist = await (await fetch(av1.url)).text();
  const variants = [...playlist.matchAll(/^#EXT-X-STREAM-INF:(.*)$/gm)].map(([, attributes]) => [
    /RESOLUTION=\d+x(\d+)/.exec(attributes)?.[1],
    /CODECS="(avc1|av01)/.exec(attributes)?.[1],
  ]);
  expect(variants[0]).toEqual(["540", "avc1"]);
  expect(variants.slice(1).toSorted()).toEqual([
    ["360", "av01"],
    ["360", "avc1"],
  ]);
});

for (const engine of ["moq", "hls"] as const) {
  test(`${engine} plays the AV1 rung where the browser decodes AV1 in hardware`, async ({
    page,
  }) => {
    await answer(page, { supported: true, powerEfficient: true });
    await mount(page, engine);
    await expect.poll(() => codecs(page), { timeout: 30_000 }).toContain("av01");
    await expectPlaying(page, engine);
    // One rung of each size is offered.
    const heights = await page.evaluate(() => window.av1Probe.rungs.map(({ height }) => height));
    expect(heights.filter((height) => height === 360)).toHaveLength(1);
  });

  for (const [what, capabilities] of [
    ["only in software", { supported: true, powerEfficient: false }],
    ["not at all", { supported: false, powerEfficient: false }],
    ["and never says so", undefined],
  ] as const) {
    test(`${engine} never plays it where the browser decodes AV1 ${what}`, async ({ page }) => {
      await answer(page, capabilities);
      await mount(page, engine);
      await expectPlaying(page, engine);
      // Long enough for either engine to have moved to another rung.
      await page.waitForTimeout(5_000);
      expect(await codecs(page)).toEqual(["avc"]);
    });
  }
}

/**
 * Makes the browser answer this about AV1, or never answer, and records which codecs it is
 * then given. CI's Chromium decodes AV1 in software, so it can play what it is told it has the
 * hardware for.
 */
async function answer(page: Page, info?: { supported: boolean; powerEfficient: boolean }) {
  await page.addInitScript((info) => {
    window.decoded = [];
    const isAv1 = (type?: string) => type?.includes("av01");
    const capabilities = MediaCapabilities.prototype;
    const { decodingInfo } = capabilities;
    capabilities.decodingInfo = async function (
      this: MediaCapabilities,
      config: MediaDecodingConfiguration,
    ) {
      const real = await decodingInfo.call(this, config);
      if (!isAv1(config.video?.contentType)) return real;
      return info ? { ...real, ...info, smooth: info.supported } : new Promise(() => {});
    } as typeof decodingInfo;
    const { isConfigSupported } = VideoDecoder;
    VideoDecoder.isConfigSupported = async (config) => {
      if (!isAv1(config.codec)) return isConfigSupported.call(VideoDecoder, config);
      if (!info) return new Promise(() => {});
      const hardware = config.hardwareAcceleration === "prefer-hardware";
      return { config, supported: hardware ? info.powerEfficient : info.supported };
    };
    const { configure } = VideoDecoder.prototype;
    VideoDecoder.prototype.configure = function (config) {
      window.decoded.push(config.codec);
      return configure.call(this, config);
    };
    const { addSourceBuffer } = MediaSource.prototype;
    MediaSource.prototype.addSourceBuffer = function (type) {
      if (type.startsWith("video/")) window.decoded.push(type);
      return addSourceBuffer.call(this, type);
    };
    const { changeType } = SourceBuffer.prototype;
    SourceBuffer.prototype.changeType = function (type) {
      if (type.startsWith("video/")) window.decoded.push(type);
      return changeType.call(this, type);
    };
  }, info);
}

/** The families of the codecs decoded so far. */
async function codecs(page: Page): Promise<string[]> {
  const decoded = await page.evaluate(() => window.decoded);
  return [...new Set(decoded.map((type) => /av01|avc/.exec(type)?.[0] ?? type))];
}

/**
 * Adds a player and has it play the 360p rungs. The MoQ engine picks them for a picture this
 * wide; hls.js goes by bandwidth alone, so there they are chosen as from the quality menu.
 */
async function mount(page: Page, engine: "moq" | "hls"): Promise<void> {
  if (engine === "hls") {
    await page.addInitScript(() => Reflect.deleteProperty(window, "WebTransport"));
  }
  await page.goto("/e2e/blank.html");
  await page.evaluate(
    async ({ module, relayUrl, hlsUrl, broadcast }) => {
      const { createPlayer }: typeof import("../player/index.ts") = await import(module);
      const container = document.getElementById("probe") as HTMLElement;
      container.style.width = "640px";
      window.av1Probe = createPlayer(container, { relayUrl, hlsUrl, broadcast, muted: true });
    },
    {
      module: "/player/index.ts",
      relayUrl: subscribeUrl(av1.stream),
      hlsUrl: engine === "hls" ? av1.url : undefined,
      broadcast: ladder,
    },
  );
  if (engine === "moq") return;
  await page.waitForFunction(() => window.av1Probe.rungs.length > 0, null, { timeout: 30_000 });
  await page.evaluate(() => {
    window.av1Probe.setRung(window.av1Probe.rungs.find(({ height }) => height === 360));
  });
}

async function expectPlaying(page: Page, engine: "moq" | "hls"): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.av1Probe.latency?.ms), { timeout: 30_000 })
    .toBeGreaterThan(0);
  expect(await page.evaluate(() => window.av1Probe.tier)).toBe(
    engine === "moq" ? "live" : "fallback",
  );
}

/** Publishes a test picture as `broadcast`, encoded as ffmpeg's `output` arguments say. */
function publish(broadcast: string, output: string, height: number): void {
  const args =
    `-nostdin -hide_banner -loglevel error -re -f lavfi ` +
    `-i testsrc2=size=${(height * 16) / 9}x${height}:rate=30 -f lavfi -i sine=sample_rate=48000 ` +
    `${output} -preset:v:0 ultrafast -tune:v:0 zerolatency -bf:v:0 0 -g 30 -pix_fmt yuv420p ` +
    `-f mp4 -movflags empty_moov+default_base_moof -frag_duration 1000 -`;
  const encoder = spawn("ffmpeg", args.split(" "), { stdio: ["ignore", "pipe", "inherit"] });
  const importer = spawn(
    moq,
    ["--connect", publishUrl(broadcast), "--broadcast", broadcast, "import", "fmp4"],
    { env: moqEnv, stdio: [encoder.stdout, "ignore", "ignore"] },
  );
  // The importer has its own end of the pipe; see hls.spec.ts.
  encoder.stdout.destroy();
  children.push(encoder, importer);
}
