// A player whose relay dies, or is only slow, moves to another one, without LL-HLS (issues #82 and
// #884). The stack's relay
// is the origin, and an edge relay of the test's own, linked to it, carries the same broadcast.
// The session endpoint is played by the test, which names the relays as control/delivery does.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Player, QoEBatch, RelaySwitch, TierChange } from "../player/index.ts";
import type { SessionReply } from "../src/session.ts";
import { barcodeArgs } from "./publish-barcode.ts";
import {
  edgeRelayPort,
  moq,
  moqEnv,
  publishUrl,
  relayAuth,
  relayToken,
  relayUrl,
} from "./stack.ts";

interface FailoverProbe {
  player: Player;
  tiers: TierChange[];
  switches: RelaySwitch[];
  /** The longest time the picture held still, and whether it went black, both since the kill. */
  longestStillMs: number;
  black: boolean;
}

declare global {
  interface Window {
    failover: FailoverProbe;
  }
}

const root = path.resolve(import.meta.dirname, "../..");
const relayBin = process.env.RELAY_BIN ?? path.join(root, ".tools/bin/moq-relay");
const edgeUrl = `http://127.0.0.1:${edgeRelayPort}`;
const hlsUrl = "http://127.0.0.1:1/never/index.m3u8";
const broadcast = "failover.hang";
// Chrome sometimes notices a killed relay before the picture has stalled.
const lost = expect.stringMatching(/^(unreachable|closed)$/);

// One edge port and one stream for all of them.
test.describe.configure({ mode: "serial" });

let edge: ChildProcess | undefined;
let encoder: ChildProcess;
let importer: ChildProcess;

test.beforeAll(() => {
  encoder = spawn("ffmpeg", barcodeArgs("-", { width: 640, height: 360, bitrate: "800k" }), {
    stdio: ["ignore", "pipe", "ignore"],
  });
  importer = spawn(
    moq,
    ["--connect", publishUrl(broadcast), "--broadcast", broadcast, "import", "ts"],
    { env: moqEnv, stdio: [encoder.stdout, "ignore", "ignore"] },
  );
  encoder.stdout?.destroy();
});

test.beforeEach(async () => {
  const peer = relayToken({ publish: [""], subscribe: [""] });
  edge = spawn(
    relayBin,
    [path.join(root, "dev/relay-auth.toml"), "--cluster-connect", `${relayUrl}/?jwt=${peer}`],
    {
      env: {
        ...moqEnv,
        MOQ_AUTH_URL: `http://127.0.0.1:${relayAuth.port}/`,
        MOQ_LISTEN: `127.0.0.1:${edgeRelayPort}`,
        MOQ_WEB_HTTP_LISTEN: `127.0.0.1:${edgeRelayPort}`,
      },
      stdio: "ignore",
    },
  );
  await expect
    .poll(async () => (await fetch(`${edgeUrl}/health`).catch(() => undefined))?.status)
    .toBe(200);
});

test.afterEach(async () => {
  encoder.kill("SIGCONT");
  await kill(edge);
});

test.afterAll(async () => {
  await kill(encoder);
  await kill(importer);
});

async function kill(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

/**
 * Plays the broadcast from the first of `relays` that has not failed and is not slow, or from the
 * first when each has. Returns what the page asked for and sent.
 */
async function mount(page: Page, relays: { id: string; url: string }[]) {
  // It outlasts the test: a renewal would paint a black frame of its own.
  const token = relayToken({ subscribe: [broadcast] });
  const seen = { asks: [] as string[], hls: 0, qoe: [] as QoEBatch[], refused: 0 };
  await page.route("**/api/session?**", async (route) => {
    const { search, searchParams } = new URL(route.request().url());
    seen.asks.push(search);
    const avoid = searchParams.getAll("failed");
    if (searchParams.has("slow")) avoid.push(searchParams.get("relay") ?? "");
    const relay = relays.find(({ id }) => !avoid.includes(id)) ?? relays[0];
    const json: SessionReply = {
      broadcast,
      relay: relay.id,
      relay_url: relay.url,
      token,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      expires_in: 3_600,
      hls_url: hlsUrl,
    };
    await route.fulfill({ json });
  });
  page.on("request", (request) => {
    if (request.url() === hlsUrl) seen.hls++;
  });
  page.on("response", (response) => {
    if (!response.url().endsWith("/api/qoe")) return;
    if (response.status() === 204) {
      seen.qoe.push(JSON.parse(response.request().postData() ?? "{}"));
    } else seen.refused++;
  });
  await page.goto("/e2e/blank.html");
  await page.evaluate(
    async ({ modules, broadcast }) => {
      const { createPlayer, reportQoE }: typeof import("../player/index.ts") = await import(
        modules.player
      );
      const { relaySession }: typeof import("../src/session.ts") = await import(modules.session);
      const container = document.getElementById("probe") as HTMLElement;
      const player = createPlayer(container, {
        session: relaySession("/api/session", broadcast),
        broadcast,
        muted: true,
      });
      reportQoE(player, { url: "/api/qoe", broadcast, flushMs: 1_000 });
      const probe: FailoverProbe = {
        player,
        tiers: [],
        switches: [],
        longestStillMs: 0,
        black: false,
      };
      player.on("tier", (change) => probe.tiers.push(change));
      player.on("relay", (change) => probe.switches.push(change));
      window.failover = probe;
      // What the viewer sees: the top canvas, on every animation frame.
      const surface = new OffscreenCanvas(64, 36).getContext("2d", { willReadFrequently: true });
      let previous = 0;
      let changedAt = 0;
      const sample = () => {
        requestAnimationFrame(sample);
        const canvas = [...container.querySelectorAll("canvas")].at(-1);
        if (!surface || !canvas || !(player.playing || changedAt)) return;
        surface.drawImage(canvas, 0, 0, 64, 36);
        const pixels = surface.getImageData(0, 0, 64, 36).data;
        let hash = 0;
        let light = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          hash = (hash * 31 + pixels[i + 1]) | 0;
          light += pixels[i] + pixels[i + 1] + pixels[i + 2];
        }
        const now = performance.now();
        if (light === 0) probe.black = true;
        if (hash !== previous) {
          if (changedAt) {
            probe.longestStillMs = Math.max(probe.longestStillMs, Math.round(now - changedAt));
          }
          previous = hash;
          changedAt = now;
        }
      };
      sample();
    },
    { modules: { player: "/player/index.ts", session: "/src/session.ts" }, broadcast },
  );
  await expect
    .poll(() => page.evaluate(() => window.failover.player.latency?.ms), { timeout: 20_000 })
    .toBeGreaterThan(0);
  return seen;
}

const probe = (page: Page) =>
  page.evaluate(() => {
    const { tiers, switches, longestStillMs, black, player } = window.failover;
    return { tiers, switches, longestStillMs, black, transport: player.transport };
  });

test("moves to another relay when its own dies, without LL-HLS", async ({ page }) => {
  const seen = await mount(page, [
    { id: "edge", url: edgeUrl },
    { id: "origin", url: relayUrl },
  ]);
  // Past the start, so the longest still is the switch.
  await page.waitForTimeout(1_000);
  await page.evaluate(() => {
    window.failover.longestStillMs = 0;
    window.failover.black = false;
  });
  await kill(edge);
  await expect
    .poll(async () => (await probe(page)).switches, { timeout: 20_000 })
    .toEqual([{ from: "edge", to: "origin", cause: lost }]);
  // It plays on, and nothing that was started meanwhile takes over later.
  await page.waitForTimeout(3_000);
  const { tiers, switches, longestStillMs, black, transport } = await probe(page);
  const summary = `picture still for ${longestStillMs} ms, then on over ${transport}`;
  test.info().annotations.push({ type: "failover", description: summary });
  console.log(`failover: ${summary}`);

  expect(tiers).toEqual([{ tier: "live", reason: "start" }]);
  expect(switches).toHaveLength(1);
  expect(seen.hls).toBe(0);
  expect(black).toBe(false);
  // 0.5 s to notice, up to 1.5 s for the relay to answer, up to 3 s of spread, then the start.
  expect(longestStillMs).toBeLessThan(7_000);
  expect(seen.asks[1]).toBe(`?broadcast=${broadcast}&failed=edge`);
  await expect
    .poll(() => seen.qoe.flatMap((batch) => batch.events), { timeout: 10_000 })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "transport", relay: "edge" }),
        expect.objectContaining({
          type: "relay",
          from: "edge",
          to: "origin",
          cause: lost,
        }),
      ]),
    );
  expect(seen.refused).toBe(0);
});

test("moves off a relay that only stutters, without LL-HLS", async ({ page }) => {
  const seen = await mount(page, [
    { id: "edge", url: edgeUrl },
    { id: "origin", url: relayUrl },
  ]);
  await page.waitForTimeout(1_000);
  // It runs for a second at a time: the picture stops again and again, and it still answers. Each
  // stop is longer, because the player puts more in hand after every one.
  for (let turn = 0; turn < 4 && (await probe(page)).switches.length === 0; turn++) {
    edge?.kill("SIGSTOP");
    await page.waitForTimeout(900 + turn * 300);
    edge?.kill("SIGCONT");
    await page.waitForTimeout(1_000);
  }
  await expect
    .poll(async () => (await probe(page)).switches, { timeout: 5_000 })
    .toEqual([{ from: "edge", to: "origin", cause: "slow" }]);
  expect(seen.asks.slice(1)).toEqual([`?broadcast=${broadcast}&relay=edge&slow=1`]);
  // Nothing depends on the slow relay any more, and the picture does not wait for the delay that the
  // stutter called for.
  await page.evaluate(() => {
    window.failover.longestStillMs = 0;
  });
  edge?.kill("SIGSTOP");
  await page.waitForTimeout(4_000);
  const { tiers, longestStillMs, black } = await probe(page);
  expect(tiers).toEqual([{ tier: "live", reason: "start" }]);
  expect(seen.hls).toBe(0);
  expect(black).toBe(false);
  expect(longestStillMs).toBeLessThan(500);
});

test("goes to LL-HLS when there is no other relay", async ({ page }) => {
  const seen = await mount(page, [{ id: "edge", url: edgeUrl }]);
  await kill(edge);
  await expect
    .poll(async () => (await probe(page)).switches, { timeout: 20_000 })
    .toEqual([{ from: "edge", cause: lost }]);
  await expect.poll(() => seen.hls).toBeGreaterThan(0);
});

test("asks for no other relay when only the picture stops", async ({ page }) => {
  const seen = await mount(page, [
    { id: "edge", url: edgeUrl },
    { id: "origin", url: relayUrl },
  ]);
  // The encoder hangs: the relay has nothing to send, and still answers.
  encoder.kill("SIGSTOP");
  await expect.poll(() => seen.hls, { timeout: 20_000 }).toBeGreaterThan(0);
  expect((await probe(page)).switches).toEqual([]);
  expect(seen.asks.filter((ask) => ask.includes("failed"))).toEqual([]);
});
