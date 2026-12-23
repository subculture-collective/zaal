// The player's fallback from MoQ to LL-HLS (issue #22), and how each tier holds its latency
// and reports QoE (issue #27): a stream published to the relay and packaged as LL-HLS,
// played through a proxy in front of the relay that the tests can cut off.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import dgram from "node:dgram";
import { once } from "node:events";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import type {
  Delivery,
  Player,
  PlayerOptions,
  QoEBatch,
  RelayAsk,
  TierChange,
} from "../player/index.ts";
import { HLS_HOLD } from "../player/latency.ts";
import type { SessionReply } from "../src/session.ts";
import { barcodeArgs } from "./publish-barcode.ts";
import {
  fallback,
  hlsEdge,
  hlsEdgeUrl,
  moq,
  moqEnv,
  otherHlsEdge,
  ports,
  publishUrl,
  relayAuth,
  relayUrl,
  subscribeUrl,
} from "./stack.ts";

interface FallbackProbe {
  player: Player;
  tiers: TierChange[];
  deliveries: Delivery[];
  startups: number[];
  latencies: number[];
  rebuffers: number[];
  /** The video's playback rate every 100 ms, on LL-HLS. */
  rates: number[];
}

declare global {
  interface Window {
    fallbackProbe: FallbackProbe;
    pip: ReturnType<typeof import("../src/pip.ts").pictureInPicture>;
    floatingNow: boolean;
    signedPlaylist: (cdn?: string) => Promise<string>;
    /** How long the picture has stood still at most, in milliseconds. */
    longestFreeze: number;
    /** When the picture on screen changed, and when the player last changed tier. */
    picture: { changes: number[]; tierAt: number };
    pictureHeld?: boolean;
  }
}

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });
// One stream and one proxy for all of them.
test.describe.configure({ mode: "serial" });

const children: ChildProcess[] = [];
let proxy: ReturnType<typeof relayProxy>;
let packager: ChildProcess;
/** The LL-HLS edge most tests use, and one of two CDNs for those that take it away. */
let firstEdge: ChildProcess;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  proxy = relayProxy(fallback.proxyPort, ports.relay);
  publish();
  startPackager();
  await expect
    .poll(async () => (await fetch(fallback.url).catch(() => undefined))?.status, {
      timeout: 90_000,
    })
    .toBe(200);
  const edge = fileURLToPath(new URL("../../deploy/hlsedge/dev.sh", import.meta.url));
  const startEdge = ({ env }: typeof hlsEdge) =>
    spawn(edge, {
      env: { ...process.env, HLS_SIGNING_KEY: relayAuth.signingKey, ...env },
      stdio: ["ignore", "inherit", "inherit"],
    });
  firstEdge = startEdge(hlsEdge);
  children.push(firstEdge, startEdge(otherHlsEdge));
  // The first run compiles it.
  for (const { url } of [hlsEdge, otherHlsEdge]) {
    await expect
      .poll(async () => (await fetch(`${url}/healthz`).catch(() => undefined))?.status, {
        timeout: 60_000,
      })
      .toBe(200);
  }
});

test.afterEach(() => proxy.unblock());

// What a viewer's network or browser lets through, and what the player then settles on (#14).
// A picture on WebSocket needs WebTransport's 500 ms head start to pass and still beat the
// 1.5 s limit; on a slow machine the viewer sees LL-HLS first and WebSocket at the retry.
for (const { name, udp, without, delivery } of [
  { name: "UDP open", udp: "open", delivery: { transport: "webtransport" } },
  { name: "UDP dropped", udp: "drop", delivery: { transport: "websocket", cause: "timeout" } },
  { name: "UDP rejected", udp: "reject", delivery: { transport: "websocket", cause: "refused" } },
  {
    name: "no WebTransport",
    udp: "open",
    without: "WebTransport",
    delivery: { transport: "ll-hls", cause: "no-webtransport" },
  },
] as const) {
  test(`reports the transport and its cause: ${name}`, async ({ page }) => {
    if (without) {
      await page.addInitScript((api) => {
        delete (window as unknown as Record<string, unknown>)[api];
      }, without);
    }
    await proxy.udp(udp);
    const batches = qoeBatches(page);
    await mount(page);
    await expect
      .poll(() => page.evaluate(() => window.fallbackProbe.deliveries.at(-1)), { timeout: 40_000 })
      .toEqual(delivery);
    await expect.poll(() => latencies(page), { timeout: 20_000 }).toBeGreaterThan(2);
    const { startups, deliveries } = await page.evaluate(() => window.fallbackProbe);
    const summary = `${name}: first picture after ${startups[0]} ms, ${JSON.stringify(deliveries)}`;
    test.info().annotations.push({ type: "transport", description: summary });
    console.log(`transport: ${summary}`);
    // The control plane took the events, and later ones say what carried them.
    await expect
      .poll(() => batches.accepted.flatMap((b) => b.events), { timeout: 10_000 })
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "transport", ...delivery }),
          expect.objectContaining({ type: "latency", transport: delivery.transport }),
        ]),
      );
    expect(batches.refused).toEqual([]);
  });
}

test.afterAll(async () => {
  proxy.close();
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }),
  );
});

for (const api of ["WebTransport", "VideoDecoder"]) {
  test(`starts on LL-HLS without ${api}`, async ({ page }) => {
    await page.addInitScript((api) => {
      delete (window as unknown as Record<string, unknown>)[api];
    }, api);
    await mount(page);
    await expectHlsPlaying(page);
    expect(await tiers(page)).toEqual([{ tier: "fallback", reason: "unsupported" }]);
    expect(await page.evaluate(() => window.fallbackProbe.player.transport)).toBe("ll-hls");
    // The playlist's dates are capture times, so the wall clock works on this tier too.
    const behind = await page.evaluate(
      () => Date.now() - (window.fallbackProbe.player.wallClock?.getTime() ?? 0),
    );
    expect(behind).toBeGreaterThan(0);
    expect(behind).toBeLessThan(5_000);
  });
}

test("starts on LL-HLS when MoQ shows no picture within 1.5 s", async ({ page }) => {
  proxy.block();
  await mount(page);
  await expect
    .poll(() => tiers(page), { timeout: 5_000 })
    .toEqual([
      { tier: "live", reason: "start" },
      { tier: "fallback", reason: "timeout" },
    ]);
  await expectHlsPlaying(page);
});

// Issue #865: the session endpoint, played by the test here, says that every relay is full. The
// choice itself is control/session's TestOverflowToHLS.
test("starts on LL-HLS when the relays are full, and moves to MoQ once there is room", async ({
  page,
}) => {
  test.setTimeout(90_000);
  let full = true;
  let asked = 0;
  await page.route("**/api/session?**", async (route) => {
    asked++;
    const relay = new URL(subscribeUrl(fallback.stream));
    const token = relay.searchParams.get("jwt") ?? "";
    const json: SessionReply = {
      broadcast: fallback.stream,
      relay: "eu-1",
      relay_url: `http://127.0.0.1:${fallback.proxyPort}`,
      token,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      expires_in: 3_600,
      hls_url: fallback.url,
      ...(full && { moq_retry_in: 5 }),
    };
    await route.fulfill({ json });
  });
  const batches = qoeBatches(page);
  const before = proxy.connections();
  await mount(page, { endpoint: true });
  const start = [
    { tier: "live", reason: "start" },
    { tier: "fallback", reason: "full" },
  ];
  await expect.poll(() => tiers(page), { timeout: 5_000 }).toEqual(start);
  await expectHlsPlaying(page);
  // Two more asks, each told the same: it stays, and never knocks on the full relay.
  await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
  expect(await tiers(page)).toEqual(start);
  expect(proxy.connections()).toBe(before);

  full = false;
  await expect
    .poll(() => tiers(page), { timeout: 20_000 })
    .toEqual([...start, { tier: "live", reason: "retry" }]);
  expect(proxy.connections()).toBeGreaterThan(before);
  expect(await page.locator("#probe video").count()).toBe(0);
  const read = await latencies(page);
  await expect.poll(() => latencies(page)).toBeGreaterThan(read + 2);
  // The control plane took the cause.
  await expect
    .poll(() => batches.accepted.flatMap((b) => b.events), { timeout: 10_000 })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "transport", transport: "ll-hls", cause: "full" }),
        expect.objectContaining({ type: "tier", tier: "fallback", reason: "full" }),
        expect.objectContaining({ type: "tier", tier: "live", reason: "retry" }),
      ]),
    );
  expect(batches.refused).toEqual([]);
});

test("switches to LL-HLS when the relay is cut off mid-stream, and back once it returns", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await mount(page);
  await expect.poll(() => latencies(page), { timeout: 20_000 }).toBeGreaterThan(2);
  expect(await page.locator("#probe canvas").count()).toBe(1);

  proxy.block();
  const blockedAt = Date.now();
  await expect
    .poll(async () => (await tiers(page)).at(-1), { timeout: 20_000 })
    .toEqual({ tier: "fallback", reason: "stalls" });
  const summary = `on LL-HLS ${Date.now() - blockedAt} ms after the relay was cut off`;
  test.info().annotations.push({ type: "fallback", description: summary });
  console.log(`fallback: ${summary}`);
  // MoQ's canvas is gone and the video plays in its place.
  await expectHlsPlaying(page);
  expect(await page.locator("#probe canvas").count()).toBe(0);

  // The player tries MoQ again 10 s after falling back.
  await page.evaluate(() => {
    window.fallbackProbe.player.muted = false;
  });
  await watchPicture(page);
  proxy.unblock();
  await expect
    .poll(async () => (await tiers(page)).at(-1), { timeout: 30_000 })
    .toEqual({ tier: "live", reason: "retry" });
  expect(await page.locator("#probe video").count()).toBe(0);
  expect(await page.evaluate(() => window.fallbackProbe.player.transport)).toMatch(
    /^(webtransport|websocket)$/,
  );
  const before = await latencies(page);
  await expect.poll(() => latencies(page)).toBeGreaterThan(before + 2);

  // The picture moves on through the change (#881).
  const picture = () => page.evaluate(() => window.picture);
  await expect
    .poll(async () => {
      const { changes, tierAt } = await picture();
      return (changes.at(-1) ?? 0) - tierAt;
    })
    .toBeGreaterThan(3_000);
  const { changes, tierAt } = await picture();
  const stills = changes
    .map((at, i) => ({ from: changes[i - 1] ?? at, to: at }))
    .filter(({ from, to }) => to > tierAt - 1_000 && from < tierAt + 3_000)
    .map(({ from, to }) => to - from);
  const still = Math.round(Math.max(...stills));
  const back = `the picture stood still for ${still} ms at most on the way back to MoQ`;
  test.info().annotations.push({ type: "fallback", description: back });
  console.log(`fallback: ${back}`);
  expect(still).toBeLessThan(300);
});

// The watch page's picture in picture (src/pip.ts) over the same player: the canvas of MoQ and
// the video of LL-HLS both float, and a change of tier leaves the window.
test("a floating picture is left when the tier changes", async ({ page }) => {
  test.setTimeout(90_000);
  await mount(page);
  await expect.poll(() => latencies(page), { timeout: 20_000 }).toBeGreaterThan(2);
  await page.evaluate(async (module) => {
    const { pictureInPicture }: typeof import("../src/pip.ts") = await import(module);
    const container = document.getElementById("probe") as HTMLElement;
    window.pip = pictureInPicture(container, document.body, {
      state: (_, active) => {
        window.floatingNow = active;
      },
      refused: (message) => console.error(message),
      keepDrawing: (keep) => window.fallbackProbe.player.keepDrawing(keep),
      closed: () => {},
    });
  }, "/src/pip.ts");
  const floating = () => page.evaluate(() => window.floatingNow);
  const element = () => page.evaluate(() => document.pictureInPictureElement?.className ?? null);

  await page.evaluate(() => window.pip.toggle());
  await expect.poll(floating).toBe(true);
  expect(await element()).toBe("player-pip-source");

  proxy.block();
  await expect
    .poll(async () => (await tiers(page)).at(-1), { timeout: 20_000 })
    .toEqual({ tier: "fallback", reason: "stalls" });
  await expect.poll(floating).toBe(false);
  expect(await element()).toBeNull();
  await expect(page.locator(".player-pip-source")).toHaveCount(0);

  await expectHlsPlaying(page);
  await page.evaluate(() => window.pip.toggle());
  await expect.poll(floating).toBe(true);
  // The LL-HLS video itself, so there is no second one and no second sound.
  expect(await page.evaluate(() => document.pictureInPictureElement?.tagName)).toBe("VIDEO");
  expect(await page.locator("video").count()).toBe(1);

  proxy.unblock();
  await expect
    .poll(async () => (await tiers(page)).at(-1), { timeout: 30_000 })
    .toEqual({ tier: "live", reason: "retry" });
  await expect.poll(floating).toBe(false);
  expect(await element()).toBeNull();
});

/**
 * Adds a player on the stream to a blank page, through the proxy, and records its events. It
 * reports QoE to the control plane every second. Without `hls` it stays on MoQ. With `signed` it
 * gets its playlists from the page's `signedPlaylist`, each good for 12 s, as from a session. With
 * `cdns` they last a minute and are on CDN `one`, or on `two` for a player that lost `one`. With
 * `endpoint` it asks /api/session, as the watch page does.
 */
async function mount(
  page: Page,
  { hls = true, signed = false, cdns = false, endpoint = false } = {},
): Promise<void> {
  const relay = new URL(subscribeUrl(fallback.stream));
  relay.port = String(fallback.proxyPort);
  await page.goto("/e2e/blank.html");
  await page.evaluate(
    async ({ module, relayUrl, hlsUrl, signed, cdns, endpoint, broadcast }) => {
      const { createPlayer, reportQoE }: typeof import("../player/index.ts") = await import(module);
      const container = document.getElementById("probe") as HTMLElement;
      const session = async ({ failedCdns = [] }: RelayAsk) => {
        const cdn = cdns ? (failedCdns.includes("one") ? "two" : "one") : undefined;
        const hlsUrl = await window.signedPlaylist(cdn);
        return { url: relayUrl, hlsUrl, hlsTtlMs: cdns ? 60_000 : 12_000, ...(cdn && { cdn }) };
      };
      let source: Partial<PlayerOptions> = signed || cdns ? { session } : { relayUrl, hlsUrl };
      if (endpoint) {
        const { relaySession }: typeof import("../src/session.ts") = await import(endpoint);
        source = { session: relaySession("/api/session", broadcast) };
      }
      const player = createPlayer(container, { ...source, broadcast, muted: true });
      reportQoE(player, { url: "/api/qoe", broadcast, flushMs: 1_000, latencyMs: 1_000 });
      const probe: FallbackProbe = {
        player,
        tiers: [],
        deliveries: [],
        startups: [],
        latencies: [],
        rebuffers: [],
        rates: [],
      };
      player.on("tier", (change) => probe.tiers.push(change));
      player.on("delivery", (delivery) => probe.deliveries.push(delivery));
      player.on("startup", ({ ms }) => probe.startups.push(ms));
      player.on("latency", ({ ms }) => probe.latencies.push(ms));
      player.on("rebuffer", ({ ms }) => probe.rebuffers.push(ms));
      setInterval(() => {
        const video = container.querySelector("video");
        if (video) probe.rates.push(video.playbackRate);
      }, 100);
      window.fallbackProbe = probe;
    },
    {
      module: "/player/index.ts",
      relayUrl: relay.href,
      hlsUrl: hls ? fallback.url : undefined,
      signed,
      cdns,
      endpoint: endpoint && "/src/session.ts",
      broadcast: fallback.stream,
    },
  );
}

test("plays MoQ close behind, back after a 2 s stall, and reports QoE", async ({ page }) => {
  test.setTimeout(120_000);
  const batches = qoeBatches(page);
  await mount(page, { hls: false });
  // The engine's "auto" delay, about 100 ms on loopback; below 300 ms counts as close.
  await expectNear(page, 150, 150, 20_000);

  proxy.block();
  await page.waitForTimeout(2_000);
  proxy.unblock();
  const resumedAt = Date.now();
  await expect.poll(() => rebuffers(page), { timeout: 20_000 }).toHaveLength(1);
  const [stall] = await rebuffers(page);
  expect(stall).toBeGreaterThan(1_000);
  const peak = Math.max(...(await page.evaluate(() => window.fallbackProbe.latencies)));
  expect(peak).toBeGreaterThan(1_500);
  // The "auto" delay grows to cover the late frames the stall left in its estimate and shrinks
  // again over about a minute (@moq/watch's 95th-percentile estimate, ~20 s half-life), so
  // after a stall MoQ settles under the plan's 1 s ceiling rather than back near 150 ms.
  const settled = await expectSettled(page, 1_000, 40_000);
  const summary = `MoQ stalled ${stall} ms, latency peaked at ${peak} ms, at ${settled} ms ${Date.now() - resumedAt} ms after the relay returned`;
  test.info().annotations.push({ type: "latency", description: summary });
  console.log(`latency: ${summary}`);
  expect(await tiers(page)).toEqual([{ tier: "live", reason: "start" }]);

  // The control plane took every batch, with each kind of event the player had.
  await expect
    .poll(() => kinds(batches.accepted), { timeout: 10_000 })
    .toEqual(expect.arrayContaining(["tier", "rung", "startup", "latency", "rebuffer"]));
  expect(batches.refused).toEqual([]);
  const latency = batches.accepted.flatMap((b) => b.events).find((e) => e.type === "latency");
  expect(latency).toMatchObject({ tier: "live", target_ms: expect.any(Number) });
  expect(latency?.target_ms).toBeGreaterThan(0);
});

test("holds LL-HLS 2.5 s behind by changing the rate at most 5%, back after a 2 s stall", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).WebTransport;
  });
  const batches = qoeBatches(page);
  await mount(page);
  await expectHlsPlaying(page);
  await expectNear(page, HLS_HOLD.targetMs, 200, 60_000);

  // Holds every LL-HLS request until the buffer has run dry and the video has waited 2 s.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`${new URL(fallback.url).origin}/**`, async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  const video = page.locator("#probe video");
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15_000 })
    .toBeLessThan(3);
  await page.waitForTimeout(2_000);
  release();
  await page.unroute(`${new URL(fallback.url).origin}/**`);
  const resumedAt = Date.now();

  await expect.poll(() => rebuffers(page), { timeout: 20_000 }).toHaveLength(1);
  const [stall] = await rebuffers(page);
  expect(stall).toBeGreaterThan(1_500);
  await expect
    .poll(async () => (await page.evaluate(() => window.fallbackProbe.latencies)).at(-1))
    .toBeGreaterThan(HLS_HOLD.targetMs + 1_000);
  const behind = (await page.evaluate(() => window.fallbackProbe.latencies)).at(-1) ?? 0;
  await expectNear(page, HLS_HOLD.targetMs, 200, 100_000);
  const rates = await page.evaluate(() => window.fallbackProbe.rates);
  const summary = `LL-HLS stalled ${stall} ms, ${behind} ms behind after it, back within 200 ms of ${HLS_HOLD.targetMs} ms ${Date.now() - resumedAt} ms after; rates ${Math.min(...rates)} to ${Math.max(...rates)}`;
  test.info().annotations.push({ type: "latency", description: summary });
  console.log(`latency: ${summary}`);
  // It caught up by playing faster, never by more than 5% either way.
  expect(Math.max(...rates)).toBe(1.05);
  expect(Math.min(...rates)).toBeGreaterThanOrEqual(0.95);
  expect(await tiers(page)).toEqual([{ tier: "fallback", reason: "unsupported" }]);
  await expect
    .poll(() => kinds(batches.accepted), { timeout: 10_000 })
    .toEqual(expect.arrayContaining(["tier", "startup", "latency", "rebuffer"]));
  expect(batches.refused).toEqual([]);
});

// The edge of issue #77 with tokens that last 12 s, where production's last an hour: the player
// must move to a new one every 9 s, and the picture must not show it.
test("plays through the edge past the life of its tokens, without a stall", async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).WebTransport;
  });
  const urls: string[] = [];
  await page.exposeFunction("signedPlaylist", () => {
    urls.push(hlsEdgeUrl(fallback.stream, 12));
    return urls.at(-1);
  });
  const statuses = new Map<string, Set<number>>();
  page.on("response", (response) => {
    if (!response.url().startsWith(hlsEdge.url)) return;
    const token = response.url().split("/")[3];
    statuses.set(token, (statuses.get(token) ?? new Set()).add(response.status()));
  });
  await mount(page, { signed: true });
  await expectHlsPlaying(page);
  await expectNear(page, HLS_HOLD.targetMs, 500, 30_000);
  const position = () =>
    page.locator("#probe video").evaluate((v: HTMLVideoElement) => v.currentTime);
  const [from, since] = [await position(), Date.now()];
  await page.waitForTimeout(30_000);
  const played = (await position()) - from;
  expect(played).toBeGreaterThan(((Date.now() - since) / 1000) * 0.9);
  expect(await rebuffers(page)).toEqual([]);
  // At least three renewals in that time, each in use, and nothing refused on the way.
  expect(statuses.size).toBeGreaterThanOrEqual(4);
  expect([...new Set([...statuses.values()].flatMap((s) => [...s]))]).toEqual([200]);
  const readings = (await page.evaluate(() => window.fallbackProbe.latencies)).slice(-60);
  const summary = `through the edge: ${Math.min(...readings)} to ${Math.max(...readings)} ms behind live over 30 s, ${statuses.size} tokens`;
  test.info().annotations.push({ type: "latency", description: summary });
  console.log(`latency: ${summary}`);
  expect(Math.max(...readings)).toBeLessThanOrEqual(4_000);

  const status = async (url: string) => (await fetch(url)).status;
  expect(await status(urls[0]), "an expired token").toBe(403);
  expect(await status(`${hlsEdge.url}/${fallback.stream}/index.m3u8`), "no token").toBe(403);
  const other = hlsEdgeUrl(fallback.stream, 60).replace(fallback.stream, "other.hang");
  expect(await status(other), "another broadcast").toBe(403);
});

test("LL-HLS stops reporting picture latency when only metadata is available", async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).WebTransport;
  });
  await mount(page);
  await expectHlsPlaying(page);
  await expect.poll(() => latencies(page)).toBeGreaterThan(0);
  const video = page.locator("#probe video");
  // Firefox can have a playlist clock with no decoded frame. Reproduce that
  // ready state while keeping the real hls.js playlist and latency timer running.
  const before = await video.evaluate((v) => {
    Object.defineProperty(v, "readyState", {
      configurable: true,
      value: HTMLMediaElement.HAVE_METADATA,
    });
    return window.fallbackProbe.latencies.length;
  });
  await page.waitForTimeout(1_200);
  expect(await latencies(page)).toBe(before);
  await video.evaluate((v) => Reflect.deleteProperty(v, "readyState"));
  await expect.poll(() => latencies(page)).toBeGreaterThan(before);
});

// Issue #885. MediaMTX's end is the packager's too, and systemd then starts both again.
for (const { what, viewer } of [
  { what: "the packager restarts", viewer: {} },
  { what: "MediaMTX dies behind the CDNs", viewer: { cdns: true } },
]) {
  test(`plays on when ${what}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      delete (window as unknown as Record<string, unknown>).WebTransport;
    });
    const edges = { one: hlsEdge, two: otherHlsEdge };
    await page.exposeFunction("signedPlaylist", (cdn: "one" | "two") =>
      hlsEdgeUrl(fallback.stream, 60, edges[cdn]),
    );
    const batches = qoeBatches(page);
    await mount(page, viewer);
    await expectHlsPlaying(page);
    await expectNear(page, HLS_HOLD.targetMs, 500, 60_000);
    expect(await rebuffers(page)).toEqual([]);

    // Its last picture stays up while the video has none.
    await page.evaluate(() => {
      new MutationObserver((changes) => {
        window.pictureHeld ||= changes.some(({ addedNodes }) =>
          [...addedNodes].some((node) => node instanceof HTMLCanvasElement),
        );
      }).observe(document.getElementById("probe") as HTMLElement, {
        childList: true,
        subtree: true,
      });
    });

    const ended = once(packager, "exit");
    if ("cdns" in viewer) execFileSync("pkill", ["-KILL", "-P", String(packager.pid), "mediamtx"]);
    else packager.kill("SIGTERM");
    const failedAt = Date.now();
    await ended;
    startPackager();
    await expect.poll(() => rebuffers(page), { timeout: 30_000, intervals: [50] }).toHaveLength(1);
    const summary = `${what}: plays again after ${Date.now() - failedAt} ms, rebuffers ${JSON.stringify(await rebuffers(page))}`;
    test.info().annotations.push({ type: "packager", description: summary });
    console.log(`packager: ${summary}`);
    expect(Date.now() - failedAt).toBeLessThan(10_000);
    expect(await page.evaluate(() => window.pictureHeld)).toBe(true);
    await expect(page.locator("#probe canvas")).toHaveCount(0);
    await expectHlsPlaying(page);
    expect(await rebuffers(page)).toHaveLength(1);
    // The same player on the same page, still on LL-HLS.
    expect(await tiers(page)).toEqual([{ tier: "fallback", reason: "unsupported" }]);
    await expect
      .poll(() => batches.accepted.flatMap((b) => b.events), { timeout: 10_000 })
      .toEqual(expect.arrayContaining([expect.objectContaining({ type: "rebuffer" })]));
    const errors = batches.accepted.flatMap((b) => b.events).filter((e) => e.type === "error");
    expect(errors.filter((e) => e.fatal)).toEqual([]);
    expect(batches.refused).toEqual([]);
  });
}

// The viewer of issue #80: two edges stand in for two CDNs, and the one that serves the picture
// stops answering, or is gone. The second of these leaves the first edge dead.
for (const [what, signal] of [
  ["stops answering", "SIGSTOP"],
  ["dies", "SIGKILL"],
] as const) {
  test(`moves to the other CDN when its own ${what}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      delete (window as unknown as Record<string, unknown>).WebTransport;
    });
    const edges = { one: hlsEdge, two: otherHlsEdge };
    const given: string[] = [];
    await page.exposeFunction("signedPlaylist", (cdn: "one" | "two") => {
      given.push(cdn);
      return hlsEdgeUrl(fallback.stream, 60, edges[cdn]);
    });
    await mount(page, { cdns: true });
    await expectHlsPlaying(page);
    await expectNear(page, HLS_HOLD.targetMs, 500, 60_000);
    expect(given).toEqual(["one"]);
    const video = page.locator("#probe video");
    await video.evaluate((v: HTMLVideoElement) => {
      let [position, since] = [v.currentTime, performance.now()];
      window.longestFreeze = 0;
      setInterval(() => {
        const now = performance.now();
        if (v.currentTime !== position) [position, since] = [v.currentTime, now];
        window.longestFreeze = Math.max(window.longestFreeze, now - since);
      }, 20);
    });

    const lostAt = Date.now();
    const position = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
    const before = await position();
    firstEdge.kill(signal);
    try {
      await page.waitForResponse(
        (response) => response.url().startsWith(otherHlsEdge.url) && response.ok(),
        { timeout: 20_000 },
      );
      const movedMs = Date.now() - lostAt;
      // Longer than the buffer it had, so this is the other CDN's picture.
      await expect.poll(position, { timeout: 20_000 }).toBeGreaterThan(before + 8);
      const freeze = Math.round(await page.evaluate(() => window.longestFreeze));
      const stalls = await rebuffers(page);
      const behind = await page.evaluate(() => window.fallbackProbe.latencies.at(-1));
      const summary = `its CDN ${what}: on the other after ${movedMs} ms, the picture stood still for ${freeze} ms at most, rebuffers ${JSON.stringify(stalls)}, ${behind} ms behind live after it`;
      test.info().annotations.push({ type: "cdn", description: summary });
      console.log(`cdn: ${summary}`);
      expect(given).toEqual(["one", "two"]);
      // The same player on the same page, still on LL-HLS.
      expect(await tiers(page)).toEqual([{ tier: "fallback", reason: "unsupported" }]);
      expect(freeze).toBeLessThan(6_000);
    } finally {
      firstEdge.kill("SIGCONT");
    }
  });
}

/** Waits until the last three latency readings are within `margin` ms of `target`. */
async function expectNear(page: Page, target: number, margin: number, timeout: number) {
  await expect
    .poll(
      async () => {
        const last = (await page.evaluate(() => window.fallbackProbe.latencies)).slice(-3);
        return last.length === 3 && last.every((ms) => Math.abs(ms - target) <= margin);
      },
      { timeout, intervals: [500] },
    )
    .toBe(true);
}

/**
 * Waits until the last three latency readings are all at most `ceiling` ms and returns the
 * newest. A timeout prints the readings.
 */
async function expectSettled(page: Page, ceiling: number, timeout: number) {
  let last: number[] = [];
  await expect
    .poll(
      async () => {
        last = (await page.evaluate(() => window.fallbackProbe.latencies)).slice(-3);
        const settled = last.length === 3 && last.every((ms) => ms <= ceiling);
        return settled ? "settled" : `last readings ${last.join(", ")} ms`;
      },
      { timeout, intervals: [500] },
    )
    .toBe("settled");
  return last[2];
}

/** The QoE batches the page sends, by whether the control plane took them. */
function qoeBatches(page: Page) {
  const batches = { accepted: [] as QoEBatch[], refused: [] as string[] };
  page.on("response", (response) => {
    if (!response.url().endsWith("/api/qoe")) return;
    const body = response.request().postData() ?? "";
    if (response.status() === 204) batches.accepted.push(JSON.parse(body));
    else batches.refused.push(`${response.status()} ${body}`);
  });
  return batches;
}

function kinds(batches: QoEBatch[]): string[] {
  return [...new Set(batches.flatMap((b) => b.events.map((e) => e.type)))];
}

function rebuffers(page: Page): Promise<number[]> {
  return page.evaluate(() => window.fallbackProbe.rebuffers);
}

function tiers(page: Page): Promise<TierChange[]> {
  return page.evaluate(() => window.fallbackProbe.tiers);
}

/** Notes in `window.picture` when the picture on screen changes, and when the tier does. */
async function watchPicture(page: Page): Promise<void> {
  await page.evaluate(async (module) => {
    const { burnedClock }: typeof import("./burned.ts") = await import(module);
    const container = document.getElementById("probe") as HTMLElement;
    const noted = { changes: [] as number[], tierAt: 0 };
    window.picture = noted;
    window.fallbackProbe.player.on("tier", () => {
      noted.tierAt = performance.now();
    });
    const clocks = new Map<Element, ReturnType<typeof burnedClock>>();
    let last: number | undefined;
    const look = () => {
      requestAnimationFrame(look);
      // An engine that starts behind the picture is in an invisible layer over it.
      const shown = [
        ...container.querySelectorAll<HTMLCanvasElement | HTMLVideoElement>("canvas, video"),
      ].findLast(
        ({ parentElement }) => parentElement && getComputedStyle(parentElement).opacity !== "0",
      );
      if (!shown) return;
      const clock = clocks.get(shown) ?? burnedClock(shown, 640, 360);
      clocks.set(shown, clock);
      const time = clock();
      if (time === undefined || time === last) return;
      last = time;
      noted.changes.push(performance.now());
    };
    look();
  }, "/e2e/burned.ts");
}

function latencies(page: Page): Promise<number> {
  return page.evaluate(() => window.fallbackProbe.latencies.length);
}

/** Waits until the player's video moves, with the stream's size and LL-HLS latency readings. */
async function expectHlsPlaying(page: Page): Promise<void> {
  const video = page.locator("#probe video");
  await expect(video).toHaveJSProperty("videoHeight", 360, { timeout: 20_000 });
  const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  const start = await time();
  await expect.poll(time).toBeGreaterThan(start + 1);
  await expect
    .poll(() => page.evaluate(() => window.fallbackProbe.player.latency?.ms))
    .toBeGreaterThan(0);
}

/** Source only: no ladder to transcode, so less load beside hls.spec.ts. */
function startPackager(): void {
  const script = fileURLToPath(new URL("../../services/packager/packager.sh", import.meta.url));
  packager = spawn(script, [`${fallback.stream}:source-only`], {
    env: {
      ...process.env,
      RELAY_URL: relayUrl,
      RELAY_SIGNING_KEY: relayAuth.signingKey,
      ...fallback.env,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  children.push(packager);
}

/** The barcode test picture, published to the relay. */
function publish(): void {
  const encoder = spawn("ffmpeg", barcodeArgs("-", { width: 640, height: 360, bitrate: "800k" }), {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const importer = spawn(
    moq,
    ["--connect", publishUrl(fallback.stream), "--broadcast", fallback.stream, "import", "ts"],
    { env: moqEnv, stdio: [encoder.stdout, "ignore", "ignore"] },
  );
  // The importer has its own end of the pipe; ffmpeg would block on this one.
  encoder.stdout.destroy();
  children.push(encoder, importer);
}

/**
 * Forwards UDP (QUIC) and TCP (the certificate fetch and WebSocket) from `port` to the relay
 * on `target`. Blocked, it drops everything in both directions, as a network that loses the
 * relay would: nothing is refused, nothing arrives. `udp` closes only UDP: `drop` as a silent
 * firewall does, and `reject` by closing the port, which the system answers with ICMP.
 */
function relayProxy(port: number, target: number) {
  let blocked = false;
  let dropUdp = false;
  let connections = 0;
  let udp: dgram.Socket | undefined;
  const upstreams = new Map<string, dgram.Socket>();
  const forward = (message: Buffer, from: dgram.RemoteInfo) => {
    if (blocked || dropUdp) return;
    const key = `${from.address}:${from.port}`;
    let upstream = upstreams.get(key);
    if (!upstream) {
      connections++;
      upstream = dgram.createSocket("udp4");
      upstream.on("message", (reply) => {
        if (!blocked && !dropUdp) udp?.send(reply, from.port, from.address);
      });
      upstreams.set(key, upstream);
    }
    upstream.send(message, target, "127.0.0.1");
  };
  const openUdp = async () => {
    if (udp) return;
    udp = dgram.createSocket("udp4").on("message", forward);
    udp.bind(port, "127.0.0.1");
    await once(udp, "listening");
  };
  void openUdp();

  const sockets = new Set<net.Socket>();
  const tcp = net.createServer((client) => {
    connections++;
    const upstream = net.connect(target, "127.0.0.1");
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ]) {
      sockets.add(from);
      from.on("data", (data) => {
        if (!blocked) to.write(data);
      });
      from.on("close", () => {
        sockets.delete(from);
        to.destroy();
      });
      from.on("error", () => from.destroy());
    }
  });
  tcp.listen(port, "127.0.0.1");

  return {
    /** How many there have been, over either protocol. */
    connections: () => connections,
    block() {
      blocked = true;
    },
    async udp(state: "open" | "drop" | "reject") {
      dropUdp = state === "drop";
      if (state !== "reject") return openUdp();
      const socket = udp;
      udp = undefined;
      if (socket) await new Promise<void>((resolve) => socket.close(() => resolve()));
    },
    unblock() {
      blocked = false;
      return this.udp("open");
    },
    close() {
      for (const socket of sockets) socket.destroy();
      for (const upstream of upstreams.values()) upstream.close();
      udp?.close();
      tcp.close();
    },
  };
}
