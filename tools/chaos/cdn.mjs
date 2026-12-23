// Fails the CDN that LL-HLS players are on, while new viewers keep arriving: steer in
// deploy/hlsedge/steering.mjs, where two of our edges stand in for two CDNs and controld
// chooses between them. The players beside them in Chromium started on the one that fails.
import { createRequire } from "node:module";
import path from "node:path";
import { LIMIT_MS, steer } from "../../deploy/hlsedge/steering.mjs";
import { pictureImpact } from "./impact.mjs";
import { serveWeb } from "./web.mjs";

/** How long a player goes on with what it has: HLS_HOLD in web/player, 2.5 s behind live. */
const BUFFER_MS = 2_500;
const failures = {
  cdn: {
    failure: "refuse",
    fails: "a CDN is gone (its edge is killed)",
    // hls.js asks again after 1 s, up to 2 s so that not everybody asks controld for another CDN
    // at once, and the plan's 3 s to start on LL-HLS.
    playersMs: 1_000 + 2_000 + 3_000,
  },
  "cdn-frozen": {
    failure: "hang",
    fails: "a CDN takes requests and never answers (SIGSTOP)",
    // The same, but it takes 3 s without a byte to call it lost.
    playersMs: 3_000 + 2_000 + 3_000,
  },
};

export async function failCdn(name, { players, slow, port, dir }) {
  const { failure, fails, playersMs } = failures[name];
  const stopWeb = await serveWeb(port + 11, path.join(dir, "web.log"));
  try {
    const { load, failedAt, steeredMs, meanwhile, played, alongside } = await steer({
      failure,
      port,
      alongside: (stack) => watch(`http://127.0.0.1:${port + 11}`, players, slow, stack),
    });
    const { until, seen } = alongside;
    const waiting = seen.filter(({ times }) => !times.some((at) => at > failedAt - 1_000));
    if (waiting.length > 0) {
      throw new Error(`${waiting.length} of ${players} players had no picture before the failure`);
    }
    const stayed = seen.filter(({ cdns }) => cdns.at(-1) !== "two").length;
    const impact = seen.map(({ times }) => pictureImpact(times, failedAt, until));
    const row = { failure: name, fails, load };
    return [
      {
        ...row,
        who: "LL-HLS players in Chromium",
        recoveredMs: impact.map((one) => one.recoveredMs),
        stillMs: impact.map((one) => one.stillMs),
        limit: { share: 1, recoveredMs: playersMs, stillMs: playersMs - BUFFER_MS },
        problems: stayed > 0 ? [`${stayed} of ${players} players did not change CDN`] : [],
        detail: { cdns: seen.map(({ cdns }) => cdns) },
      },
      {
        ...row,
        // Each is a player that starts on a dead CDN and has to find out by itself.
        count: meanwhile.one + meanwhile.two,
        who: `new viewers, ${meanwhile.one} of them sent to the failed CDN`,
        recoveredMs: [steeredMs],
        stillMs: [],
        // #80's limit.
        limit: { share: 1, recoveredMs: LIMIT_MS },
        problems: played === 200 ? [] : [`the other CDN answered ${played}`],
      },
    ];
  } finally {
    stopWeb();
  }
}

/** Has `count` players watch the stream over LL-HLS, from CDN `one` while it is healthy. */
async function watch(webUrl, count, slow, { control, stream, over }) {
  const { chromium } = createRequire(new URL("../../web/package.json", import.meta.url))(
    "@playwright/test",
  );
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  try {
    const pages = await Promise.all(
      Array.from({ length: count }, async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
        const page = await context.newPage();
        // Without it the player starts on LL-HLS.
        await page.addInitScript(() => delete window.WebTransport);
        const cdns = [];
        await page.route("**/api/session?**", async (route) => {
          const { search, searchParams } = new URL(route.request().url());
          const lost = searchParams.has("failed_cdn");
          // As if the control plane took too long to name another.
          if (slow && lost) await new Promise((resolve) => setTimeout(resolve, 10_000));
          const stay = lost || searchParams.has("cdn") ? "" : "&cdn=one";
          const answer = await fetch(`${control}/api/session${search}${stay}`);
          const json = await answer.json();
          cdns.push(json.cdn);
          // The page may be closed by now.
          await route.fulfill({ status: answer.status, json }).catch(() => {});
        });
        await page.goto(`${webUrl}/e2e/blank.html`);
        // Vite reloads the page when it first has to bundle the player's imports.
        await page.evaluate(play, stream).catch(async () => {
          await page.waitForLoadState();
          await page.evaluate(play, stream);
        });
        return { page, cdns };
      }),
    );
    await over;
    const until = Date.now();
    const seen = await Promise.all(
      pages.map(async ({ page, cdns }) => ({
        cdns,
        times: await page.evaluate(() => window.pictures),
      })),
    );
    return { until, seen };
  } finally {
    await browser.close();
  }
}

/** Runs in the page. */
async function play(broadcast) {
  // Not literals, so Node does not try to resolve them.
  const modules = { player: "/player/index.ts", session: "/src/session.ts" };
  const { createPlayer } = await import(modules.player);
  const { relaySession } = await import(modules.session);
  const container = document.getElementById("probe");
  const session = relaySession("/api/session", broadcast);
  createPlayer(container, { session, broadcast, muted: true });
  window.pictures = [];
  let video;
  let last;
  // The video's clock also moves while hls.js nudges it over a hole, so a picture is a frame
  // that is newer than any before.
  const frame = (_, { mediaTime }) => {
    if (!(mediaTime <= last)) {
      last = mediaTime;
      window.pictures.push(performance.timeOrigin + performance.now());
    }
    video.requestVideoFrameCallback(frame);
  };
  const find = setInterval(() => {
    video = container.querySelector("video");
    if (!video) return;
    clearInterval(find);
    video.requestVideoFrameCallback(frame);
  }, 50);
}
