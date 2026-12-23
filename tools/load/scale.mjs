// The stack for the scale tests in docs/scale-tests.md, on test keys of its own: a relay
// tree (deploy/relay/local-tree.mjs), a stream on it, LL-HLS from an edge in each region,
// and with --vendor a relay that plays another vendor's. It writes targets.json for
// fleet.mjs and runs until Ctrl-C.
//
// Everything runs here unless --tree and --part say otherwise: then this is the part of the
// tree with the home relay, and the regions run local-tree.mjs on servers of their own.
//
// LL-HLS here goes through hlsedge with signed URLs. Edges on other servers are named with
// --edge and need hls-edge.env from --dir.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { LocalTree, localTree, prepare, sign } from "../../deploy/relay/local-tree.mjs";
import { delivery } from "../../deploy/relay/tree.mjs";
import { barcodeArgs } from "../../web/e2e/publish-barcode.ts";
import { clockOffset } from "./clock.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const file = (name) => path.join(root, name);
const { values } = parseArgs({
  options: {
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "4860" },
    dir: { type: "string", default: file(".tools/scale") },
    tree: { type: "string" },
    part: { type: "string", multiple: true },
    workers: { type: "string" },
    // The stream's encoding, as for load.mjs.
    size: { type: "string", default: "1280x720" },
    fps: { type: "string", default: "30" },
    bitrate: { type: "string", default: "3M" },
    "audio-rate": { type: "string", default: "48000" },
    "audio-bitrate": { type: "string", default: "128k" },
    small: { type: "string", default: "0" },
    hls: { type: "boolean", default: false },
    edge: { type: "string", multiple: true, default: [] },
    vendor: { type: "boolean", default: false },
  },
});
const STREAM = "load-1.hang";
const [width, height] = values.size.split("x").map(Number);
const FULL = {
  width,
  height,
  fps: Number(values.fps),
  bitrate: values.bitrate,
  audioRate: Number(values["audio-rate"]),
  audioBitrate: values["audio-bitrate"],
};
const SMALL = { width: 640, height: 360, fps: 30, bitrate: "600k" };

const dir = path.resolve(values.dir);
// The tree takes the 7 ports from --port, and each relay another 10 and 20 above its own.
const first = Number(values.port);
const at = (n, host = values.host) => `${host}:${first + 30 + n}`;
const tree = values.tree
  ? JSON.parse(readFileSync(values.tree, "utf8"))
  : localTree(first, values.host);
const regions = tree.regions.map((region) => region.id);
const parts = values.part ?? ["home", ...regions];

prepare(dir, tree);
const relays = new LocalTree(dir, tree, {
  relayEnv: {
    // As production has it: here nothing sits between the relay and its viewers.
    MOQ_QUIC_GSO: "true",
    ...(values.workers ? { MOQ_RUNTIME_WORKERS: values.workers } : {}),
  },
});
const ca = relays.file("ca.crt");
// For every moq and controller started here, which are to trust the test certificates.
const trust = { MOQ_CONNECT_TLS_ROOT: ca, SSL_CERT_FILE: ca };

/** Processes by region, for a test that kills one: `kill -9 $(cat <dir>/pids/eu)`. */
const pids = {
  vendor: [],
  ...Object.fromEntries(regions.map((id) => [id, []])),
};
const failures = [];

/** A process the test needs until the end, unless it belongs to a region the test may kill. */
function service(name, command, args, { env, stdin, stdout, region } = {}) {
  const child = relays.spawn(name, "home", [command, ...args], {
    env,
    stdin,
    stdout,
  });
  if (region) pids[region].push(child.pid);
  else child.on("exit", (code, signal) => failures.push(`${name} ended (${signal ?? code})`));
  return child;
}

async function until(what, ready, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await ready().catch(() => false))) {
    if (failures.length) throw new Error(`${failures[0]}; see ${dir}/logs`);
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; see ${dir}/logs`);
    await sleep(250);
  }
}

const answers = async (url) => (await fetch(url, { signal: AbortSignal.timeout(5_000) })).ok;
const onRelay = (broadcast, url, version = []) =>
  until(`${broadcast} on ${new URL(url).host}`, async () => {
    const args = ["--connect", url, ...version, "--broadcast", broadcast, "fetch", "catalog.json"];
    const env = { PATH: process.env.PATH, ...trust };
    const read = await promisify(execFile)(file(".tools/bin/moq"), args, {
      env,
      timeout: 5_000,
    });
    return Boolean(JSON.parse(read.stdout).video);
  });

const watching = (id, broadcast) =>
  `${relays.url(id)}?jwt=${sign(dir, { subscribe: broadcast, ttl: "24h" })}`;

/** Publishes one encoder's stream to the home relay under each name. */
function publish(names, video) {
  const encoder = service(`encode-${video.height}`, "ffmpeg", barcodeArgs("-", video), {
    stdout: "pipe",
  });
  encoder.stdout.setMaxListeners(0);
  for (const name of names) {
    const token = sign(dir, { publish: name, ttl: "24h" });
    const importer = relays.publisher(`publish-${name}`, "home", name, token);
    importer.on("exit", () => failures.push(`the publisher of ${name} ended`));
    importer.stdin.on("error", () => {});
    encoder.stdout.pipe(importer.stdin);
  }
}

/** The packager, and an edge for each region in front of it, as viewers would reach them. */
async function startHls() {
  const packager = file("services/target/release/switch-tv-packager");
  service("packager", file("services/packager/packager.sh"), [`${STREAM}:source-only`], {
    env: {
      ...trust,
      RELAY_URL: tree.home,
      RELAY_SIGNING_KEY: relays.file("signing.jwk"),
      HLS_LISTEN: at(0, "127.0.0.1"),
      MEDIAMTX_HLS_PORT: String(first + 31),
      MEDIAMTX_SRT_PORT: String(first + 32),
      ...(existsSync(packager) ? { PACKAGER_BIN: packager } : {}),
    },
  });
  await until(
    "LL-HLS",
    () => answers(`http://${at(0, "127.0.0.1")}/${STREAM}/index.m3u8`),
    600_000,
  );
  const hlsedge = path.join(dir, "hlsedge");
  execFileSync("go", ["build", "-o", hlsedge, "./cmd/hlsedge"], {
    cwd: file("control"),
  });
  const run = (...args) => execFileSync(hlsedge, args, { encoding: "utf8" }).trim();
  const key = relays.file("signing.jwk");
  const origin = `http://${at(0, "127.0.0.1")}`;
  const settings = {
    HLS_EDGE_KEYS: run("public-key", key),
    HLS_EDGE_ORIGIN: origin,
  };
  const here = regions.filter((region) => parts.includes(region));
  // An edge on another server, or a CDN, cannot reach the packager, only an edge here. Viewers
  // use that one only if there is no other.
  const originOnly = here.length === 0 && values.edge.length > 0;
  if (here.length === 0) here.push("home");
  const elsewhere = [settings.HLS_EDGE_KEYS, `http://${at(3)}`];
  const env = "HLS_EDGE_KEYS=%\nHLS_EDGE_ORIGIN=%\nHLS_EDGE_FORWARD_TOKENS=true\n";
  writeFileSync(
    relays.file("hls-edge.env"),
    env.replace(/%/g, () => elsewhere.shift()),
  );
  for (const [i, region] of here.entries()) {
    const env = { ...settings, HLS_EDGE_LISTEN: at(3 + i) };
    service(`hls-edge-${region}`, hlsedge, [], {
      env,
      region: pids[region] && region,
    });
  }
  const signed = run("sign", "-key", key, "-ttl", "24h", STREAM);
  const playlist = (edge) => `${edge}/${signed}/${STREAM}/index.m3u8`;
  const own = here.map((_, i) => playlist(`http://${at(3 + i)}`));
  for (const url of own) await until("an LL-HLS edge", () => answers(url));
  return [...(originOnly ? [] : own), ...values.edge.map(playlist)];
}

/** Another vendor's relay, which speaks moq-transport and gets the stream from the forwarder. */
async function startVendor() {
  const url = `http://${at(5)}`;
  service("vendor", file(".tools/bin/moq-relay"), [file("dev/relay-auth.toml")], {
    region: "vendor",
    env: {
      MOQ_LISTEN: at(5),
      MOQ_WEB_HTTP_LISTEN: at(5),
      MOQ_INTERNAL_LISTEN: at(6, "127.0.0.1"),
      MOQ_LISTEN_VERSION: "moq-transport-18",
      // The home relay's auth server: this vendor takes our tokens, which no real one does.
      MOQ_AUTH_URL: `http://127.0.0.1:${Number(new URL(tree.home).port) + 20}/`,
      MOQ_STATS_ENABLED: "true",
      ...(values.workers ? { MOQ_RUNTIME_WORKERS: values.workers } : {}),
    },
  });
  await until("the vendor's relay", () => answers(`${url}/certificate.sha256`));
  const forward = file("services/forward/target/release/switch-tv-forward");
  const token = sign(dir, { publish: STREAM, ttl: "24h" });
  // Its standard input closing is what stops it. It is home's process, and home stays.
  service("forward", forward, [STREAM], {
    region: "vendor",
    stdin: "pipe",
    env: {
      ...trust,
      FORWARD_FROM: watching("home", STREAM),
      FORWARD_TO: `${url}/?jwt=${token}`,
    },
  });
  await onRelay(STREAM, `${url}/?jwt=${sign(dir, { subscribe: STREAM })}`, [
    "--connect-version",
    "moq-transport-18",
  ]);
  return url;
}

/** Where viewers watch, with neighbours in the list in different places: a viewer who loses
 * its relay turns to the next one. */
function serving() {
  const edges = tree.regions.map((region) => region.edges ?? [region.origin]);
  const most = Math.max(...edges.map((list) => list.length));
  return Array.from({ length: most }, (_, i) => edges.flatMap((list) => list[i]?.id ?? [])).flat();
}

const stopped = new Promise((resolve) => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, resolve);
});
let status = 0;
try {
  const targetsFile = relays.file("targets.json");
  rmSync(targetsFile, { force: true });
  await relays.start("home");
  publish([STREAM], FULL);
  const small = Array.from({ length: Number(values.small) }, (_, i) => `small-${i + 1}.hang`);
  if (small.length > 0) publish(small, SMALL);
  await onRelay(STREAM, watching("home", STREAM));
  for (const relay of relays.relays) {
    if (!parts.includes(relay.region)) continue;
    await relays.start(relay.id);
    pids[relay.region].push(relays.pid(relay.id));
  }
  // Read by moq and by Node's own children from here on.
  Object.assign(process.env, trust);
  const leadMs = await clockOffset(watching("home", STREAM), STREAM, FULL);
  const smallLeadMs = small[0]
    ? await clockOffset(watching("home", small[0]), small[0], SMALL)
    : undefined;
  const hls = values.hls ? await startHls() : [];
  const vendor = values.vendor ? [await startVendor()] : [];
  const token = sign(dir, { subscribe: "", ttl: "24h" });
  const own = serving().map((id) => relays.url(id));
  const targets = {
    tlsRoot: readFileSync(ca, "utf8"),
    moq: [
      ...[...own, ...vendor].map((url) => ({
        url,
        broadcast: STREAM,
        token,
        leadMs,
      })),
      ...small.map((broadcast, i) => ({
        url: own[i % own.length],
        broadcast,
        token,
        leadMs: smallLeadMs,
      })),
    ],
    hls: hls.map((url) => ({ url, broadcast: STREAM, leadMs })),
  };
  // For controld, which region-drill.mjs starts. local-tree.mjs's relays have no
  // relayhealth (tree.mjs's health_url) beside them and answer for themselves.
  const config = delivery(tree);
  for (const relay of config.relays) relay.health_url = `${relay.url}/health`;
  writeFileSync(relays.file("delivery.json"), JSON.stringify(config));
  mkdirSync(relays.file("pids"), { recursive: true });
  for (const [name, list] of Object.entries(pids)) {
    if (list.length > 0) writeFileSync(relays.file(`pids/${name}`), `${list.join(" ")}\n`);
  }
  writeFileSync(targetsFile, `${JSON.stringify(targets, null, 2)}\n`, {
    mode: 0o600,
  });
  console.log(`scale: up until Ctrl-C; targets in ${targetsFile}`);
  while (failures.length === 0)
    if ((await Promise.race([stopped, sleep(1_000, "on")])) !== "on") break;
  if (failures.length > 0) throw new Error(`${failures[0]}; see ${dir}/logs`);
} catch (error) {
  console.error(`scale: ${error.message}`);
  status = 1;
} finally {
  // The packager stops MediaMTX, if it is asked and not killed.
  await relays.stop("packager", "SIGTERM");
  await relays.stopAll();
}
process.exit(status);
