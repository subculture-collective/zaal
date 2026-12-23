// What people see when a region's relays die: browser pages with the web player, sent to
// their relays by a real controld, on the stack that scale.mjs holds up. fleet.mjs has the
// numbers for thousands of viewers, but its viewers only imitate the player's rules.
//
//   node tools/load/region-drill.mjs --stack <scale.mjs's --dir> [--kill eu] [--pages 8]
//
// Every page starts in the region that is killed. It prints a row for each and writes
// drill.json beside targets.json. docs/scale-tests.md, #83.
import { spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { openSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadavg } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../..", import.meta.url));
const { values } = parseArgs({
  options: {
    stack: { type: "string", default: path.join(root, ".tools/scale") },
    kill: { type: "string", default: "eu" },
    pages: { type: "string", default: "8" },
    port: { type: "string", default: "4810" },
    settle: { type: "string", default: "10" },
    after: { type: "string", default: "40" },
  },
});
const stack = (name) => path.join(path.resolve(values.stack), name);
const port = Number(values.port);
const targets = JSON.parse(readFileSync(stack("targets.json"), "utf8"));
const { broadcast } = targets.moq[0];

// Viewers here come from no known country, so the default region is where they all start.
const delivery = JSON.parse(readFileSync(stack("delivery.json"), "utf8"));
writeFileSync(
  stack("drill-delivery.json"),
  JSON.stringify({ ...delivery, default_region: values.kill }),
);
// LL-HLS has one address for everyone: the last edge's, in a region that stays.
const hls = targets.hls
  .at(-1)
  ?.url.replace(/\/[^/]+\/[^/]+\/index\.m3u8$/, "/{token}/{broadcast}/index.m3u8");

const children = [];
function service(name, command, args, { cwd = root, env } = {}) {
  const log = openSync(stack(`logs/${name}.log`), "w");
  const stdio = ["ignore", log, log];
  const options = {
    cwd,
    env: { ...process.env, ...env },
    detached: true,
    stdio,
  };
  children.push(spawn(command, args, options));
}
async function until(what, url) {
  for (let i = 0; i < 600; i++) {
    if ((await fetch(url).catch(() => undefined))?.ok) return;
    await sleep(200);
  }
  throw new Error(`${what} did not start; see ${stack("logs")}`);
}

/** Runs in the page: the watch page's player, and how long its picture stood still. */
async function play({ broadcast }) {
  // Not literals, so Node does not try to resolve them.
  const modules = { player: "/player/index.ts", session: "/src/session.ts" };
  const { createPlayer } = await import(modules.player);
  const { relaySession } = await import(modules.session);
  const container = document.getElementById("probe");
  const session = relaySession("/api/session", broadcast);
  const player = createPlayer(container, { session, broadcast, muted: true });
  const seen = { rebuffers: [], tiers: [], relays: [], stills: [] };
  player.on("rebuffer", ({ ms }) => seen.rebuffers.push({ at: Date.now(), ms }));
  player.on("tier", (change) => seen.tiers.push({ at: Date.now(), ...change }));
  player.on("relay", (change) => seen.relays.push({ at: Date.now(), ...change }));
  window.drill = seen;
  const surface = new OffscreenCanvas(64, 36).getContext("2d", {
    willReadFrequently: true,
  });
  let previous;
  let changedAt;
  const sample = () => {
    requestAnimationFrame(sample);
    // An engine that starts behind the picture is in an invisible layer over it.
    const picture = [...container.querySelectorAll("canvas, video")]
      .filter(({ parentElement }) => getComputedStyle(parentElement).opacity !== "0")
      .at(-1);
    if (!picture || (picture.tagName === "VIDEO" && picture.readyState < 2)) return;
    surface.drawImage(picture, 0, 0, 64, 36);
    const { data } = surface.getImageData(0, 0, 64, 36);
    let hash = 0;
    for (let i = 0; i < data.length; i += 4) hash = (hash * 31 + data[i + 1]) | 0;
    if (hash === previous) return;
    if (previous !== undefined && Date.now() - changedAt > 500) {
      seen.stills.push({ at: changedAt, ms: Date.now() - changedAt });
    }
    previous = hash;
    changedAt = Date.now();
  };
  sample();
}

let browser;
let status = 0;
try {
  const key = stack("signing.jwk");
  service("control", path.join(root, "deploy/control/dev.sh"), [], {
    env: {
      CONTROL_PORT: String(port),
      CONTROL_INTERNAL_PORT: String(port + 1),
      CONTROL_DB_PORT: String(port + 2),
      CONTROL_DB_DIR: "",
      CONTROL_MAIL_DIR: stack("mail"),
      WEB_PORT: String(port + 3),
      DELIVERY_CONFIG: stack("drill-delivery.json"),
      // The relays' health checks answer with the test authority's certificate.
      SSL_CERT_FILE: stack("ca.crt"),
      RELAY_SIGNING_KEY: key,
      ...(hls ? { HLS_URL: hls, HLS_SIGNING_KEY: key } : {}),
    },
  });
  const vite = path.join(root, "web/node_modules/.bin/vite");
  service("web", vite, ["--host", "127.0.0.1", "--port", String(port + 3), "--strictPort"], {
    cwd: path.join(root, "web"),
    env: { CONTROL_URL: `http://127.0.0.1:${port}` },
  });
  const web = `http://127.0.0.1:${port + 3}`;
  await until("controld", `http://127.0.0.1:${port}/healthz`);
  await until("the web server", `${web}/e2e/blank.html`);
  // Three passes of the relays' health checks.
  await sleep(12_000);

  const { chromium } = createRequire(path.join(root, "web/package.json"))("@playwright/test");
  const spki = new X509Certificate(readFileSync(stack("relay.crt"))).publicKey;
  const pin = createHash("sha256").update(spki.export({ type: "spki", format: "der" }));
  browser = await chromium.launch({
    args: [`--ignore-certificate-errors-spki-list=${pin.digest("base64")}`],
  });
  const pages = await Promise.all(
    Array.from({ length: Number(values.pages) }, async () => {
      const page = await (await browser.newContext()).newPage();
      await page.goto(`${web}/e2e/blank.html`);
      await page.evaluate(play, { broadcast });
      return page;
    }),
  );
  await sleep(Number(values.settle) * 1_000);
  const killedAt = Date.now();
  for (const pid of readFileSync(stack(`pids/${values.kill}`), "utf8")
    .trim()
    .split(" ")) {
    process.kill(Number(pid), "SIGKILL");
  }
  console.log(`drill: ${values.kill} is dead; load average ${loadavg()[0].toFixed(1)}`);
  await sleep(Number(values.after) * 1_000);

  const rows = await Promise.all(
    pages.map(async (page) => {
      const seen = await page.evaluate(() => window.drill);
      const since = (list) =>
        list.flatMap(({ at, ...rest }) =>
          at >= killedAt - 1_000 ? [{ seconds: (at - killedAt) / 1000, ...rest }] : [],
        );
      return Object.fromEntries(Object.entries(seen).map(([name, list]) => [name, since(list)]));
    }),
  );
  writeFileSync(
    stack("drill.json"),
    `${JSON.stringify({ killedAt, load: loadavg(), rows }, null, 2)}\n`,
  );
  for (const { rebuffers, stills, relays, tiers } of rows) {
    const ms = (list) => list.map((one) => Math.round(one.ms)).join(", ") || "none";
    const moves = relays.map(({ from, to }) => `${from} to ${to ?? "none"}`).join(", ") || "none";
    const tier = tiers.map(({ tier, reason }) => `${tier} (${reason})`).join(", ") || "none";
    console.log(
      `rebuffers (ms): ${ms(rebuffers)}; picture still (ms): ${ms(stills)}; relay: ${moves}; tier: ${tier}`,
    );
  }
  const worst = Math.max(...rows.map((row) => row.rebuffers.length));
  console.log(
    `drill: at most ${worst} rebuffers a viewer; load average ${loadavg()[0].toFixed(1)}`,
  );
  if (worst > 1) status = 1;
} catch (error) {
  console.error(`drill: ${error.message}`);
  status = 1;
} finally {
  await browser?.close();
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // It has gone.
    }
  }
  await sleep(2_000);
}
process.exit(status);
