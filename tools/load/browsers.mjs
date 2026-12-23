// The load test's real viewers: a few headless Chromium pages that play a stream,
// one with the MoQ player and one with hls.js in low-latency mode, and read the
// clock burned into each picture they paint.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const web = new URL("../../web/", import.meta.url);

/**
 * Opens a page for each of `views` ({ tier: "moq" | "hls", url, broadcast, and
 * on MoQ optionally hlsUrl, qoe, relays and moveMs }) and watches until `until`. With
 * `hlsUrl` the player may fall back to LL-HLS; with `qoe` it reports QoE to that path
 * of the web server. With `relays` ({ relay, url } each) instead of `url` it is on the
 * first of them it has not lost, and hears of another `moveMs` after it asks for one, also
 * when its own is only slow. Returns, in the same order, what meter.mjs's browserViewer
 * takes, the player's tier and relay changes, and when it asked for the playlist at
 * `hlsUrl`. `args` are Chromium's.
 */
export async function watchInBrowsers(webUrl, views, { from, until, args }) {
  if (views.length === 0) return [];
  const { chromium } = createRequire(new URL("package.json", web))("@playwright/test");
  const hlsJs = fileURLToPath(new URL("node_modules/hls.js/dist/hls.min.js", web));
  // load.mjs handles signals: Playwright's own handlers would exit before it had
  // stopped the rest of the stack. The browser is still closed on exit.
  const browser = await chromium.launch({
    args,
    handleSIGHUP: false,
    handleSIGINT: false,
    handleSIGTERM: false,
  });
  try {
    return await Promise.all(
      views.map(async (view) => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
        const page = await context.newPage();
        const crashes = [];
        page.on("pageerror", (error) => crashes.push(error.message));
        const hlsAsks = [];
        page.on("request", (request) => {
          if (request.url() === view.hlsUrl) hlsAsks.push(Date.now());
        });
        const openedAt = Date.now();
        try {
          // A blank page of the web app, whose server provides the player and the barcode reader.
          await page.goto(`${webUrl}/e2e/blank.html`);
          if (view.tier === "hls") await page.addScriptTag({ path: hlsJs });
          const seen = await page.evaluate(play, { ...view, from, until });
          return { openedAt, hlsAsks, ...seen, errors: [...seen.errors, ...crashes] };
        } catch (error) {
          return { openedAt, shown: [], errors: [error.message.split("\n")[0], ...crashes] };
        }
      }),
    );
  } finally {
    await browser.close();
  }
}

/** Runs in the page. */
async function play({ tier, url, relays, moveMs = 0, broadcast, hlsUrl, qoe, from, until }) {
  // Not literals, so Node does not try to resolve them.
  const modules = { burned: "/e2e/burned.ts", player: "/player/index.ts" };
  const { burnedClock, sinceBurned } = await import(modules.burned);
  const errors = [];
  const shown = [];
  const tiers = [];
  const moves = [];
  let firstAt;
  let last;
  const see = (burned, at) => {
    if (burned === undefined || burned === last) return;
    last = burned;
    firstAt ??= at;
    if (at >= from && at <= until) shown.push([at, sinceBurned(at, burned)]);
  };
  const container = document.getElementById("probe");

  if (tier === "moq") {
    const { createPlayer, reportQoE } = await import(modules.player);
    // What the control plane answers: control/delivery.
    const session = async ({ relay: on, failed = [], slow }) => {
      const avoid = slow ? [...failed, on] : failed;
      if (avoid.length > 0) await new Promise((resolve) => setTimeout(resolve, moveMs));
      return relays.find(({ relay }) => !avoid.includes(relay)) ?? relays[0];
    };
    const source = relays ? { session } : { relayUrl: url };
    const player = createPlayer(container, { ...source, broadcast, hlsUrl, muted: true });
    player.on("error", (error) => errors.push(error.message));
    player.on("tier", ({ tier, reason }) => tiers.push({ at: Date.now(), tier, reason }));
    player.on("relay", (move) => moves.push({ at: Date.now(), ...move }));
    if (qoe) {
      const stopReporting = reportQoE(player, { url: qoe, broadcast });
      setTimeout(stopReporting, until - Date.now());
    }
    const burned = burnedClock(container.querySelector("canvas"));
    // A message posted from an animation frame runs after the player has painted in it.
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      see(burned(), performance.timeOrigin + performance.now());
      if (Date.now() < until) requestAnimationFrame(() => channel.port2.postMessage(null));
    };
    requestAnimationFrame(() => channel.port2.postMessage(null));
  } else {
    const video = document.createElement("video");
    Object.assign(video, { muted: true, autoplay: true, playsInline: true });
    video.style.cssText = "width: 1280px; display: block";
    container.replaceChildren(video);
    const hls = new window.Hls({ lowLatencyMode: true });
    hls.on(window.Hls.Events.ERROR, (_, data) => errors.push(data.details));
    hls.loadSource(url);
    hls.attachMedia(video);
    const onFrame = (_, frame) => {
      const burned = burnedClock(video, video.videoWidth, video.videoHeight)();
      see(burned, performance.timeOrigin + frame.expectedDisplayTime);
      if (Date.now() < until) video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  }

  // A second more, for the last QoE batch.
  await new Promise((resolve) => setTimeout(resolve, until - Date.now() + (qoe ? 1_000 : 0)));
  return { firstAt, shown, errors, tiers, moves };
}
