// What each relay between the home relay and a viewer adds: the same pictures, timed as they
// reach viewers at the home relay, at a region's origin and at its edge (README.md, "Relays
// in other regions"). Needs what `make e2e-tree` builds.
//
//   node deploy/relay/latency.mjs loopback
//   node deploy/relay/latency.mjs netem     # needs tc (iproute2)
//
// `netem` puts each region in a network namespace of its own, with a link to home that delays
// every packet by 30 ms each way for one region and 80 ms for the other. The namespaces belong
// to an unprivileged user namespace, so the host's interfaces are untouched and everything
// ends with this process.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { LocalTree, localTree, prepare } from "./local-tree.mjs";

const SECONDS = 35;
/** Left out at the start, where a viewer catches up from the last keyframe. */
const SETTLE_MS = 5_000;
const DELAYS_MS = { eu: 30, us: 80 };
const broadcast = "test.hang";
const port = Number(process.env.RELAY_TREE_PORT ?? 4860);
const mode = process.argv[2];

if (mode === "netem" && !process.env.RELAY_TREE_INSIDE) {
  const flags = ["--user", "--map-root-user", "--net", "--pid", "--fork", "--mount-proc"];
  const self = [process.execPath, ...process.argv.slice(1)];
  const inside = spawnSync("unshare", [...flags, "--kill-child", ...self], {
    stdio: "inherit",
    env: { ...process.env, RELAY_TREE_INSIDE: "1", PATH: `${process.env.PATH}:/usr/sbin:/sbin` },
  });
  process.exit(inside.status ?? 1);
}

/** Starts a region's namespace, linked to this one; returns the command that enters it. */
async function region(n, delayMs) {
  const run = (command, ...args) => execFileSync(command, args, { stdio: "inherit" });
  const holder = spawn("unshare", ["--net", "sleep", "infinity"], { stdio: "ignore" });
  const net = (pid) => readlinkSync(`/proc/${pid}/ns/net`);
  while (net(holder.pid) === net("self")) await sleep(20);
  const enter = ["nsenter", "-t", String(holder.pid), "-n"];
  const [home, away] = [`home${n}`, `away${n}`];
  run("ip", "link", "add", home, "type", "veth", "peer", "name", away, "netns", String(holder.pid));
  const sides = [
    [[], home, `10.251.${n}.1/24`],
    [enter, away, `10.251.${n}.2/24`],
  ];
  for (const [prefix, link, address] of sides) {
    const ip = (...args) => run(...prefix, "ip", ...args);
    ip("link", "set", "lo", "up");
    ip("addr", "add", address, "dev", link);
    // One segment a packet, or netem delays and drops whole trains of them.
    ip("link", "set", link, "gso_max_segs", "1", "up");
    const netem = ["root", "netem", "delay", `${delayMs}ms`, "limit", "10000"];
    run(...prefix, "tc", "qdisc", "add", "dev", link, ...netem);
  }
  run(...enter, "ip", "route", "add", "default", "via", `10.251.${n}.1`);
  return enter;
}

/** The milliseconds between two viewers' arrivals of the same pictures. */
function between(earlier, later) {
  const arrivals = new Map(earlier.media.map(({ capture, arrival }) => [capture, arrival]));
  const settled = later.media[0].arrival + SETTLE_MS;
  const waits = later.media
    .filter(({ capture, arrival }) => arrival > settled && arrivals.has(capture))
    .map(({ capture, arrival }) => arrival - arrivals.get(capture))
    .sort((a, b) => a - b);
  const mean = waits.reduce((sum, wait) => sum + wait, 0) / waits.length;
  const at = (share) => waits[Math.floor(share * (waits.length - 1))];
  return `${mean.toFixed(1)} | ${at(0.5)} | ${at(0.95)} | ${waits.length}`;
}

const description = localTree(port);
const enter = {};
if (mode === "netem") {
  execFileSync("ip", ["link", "set", "lo", "up"]);
  execFileSync("ip", ["addr", "add", "10.251.0.1/32", "dev", "lo"]);
  description.home = `https://10.251.0.1:${port}`;
  for (const [i, { id, origin, edges }] of description.regions.entries()) {
    enter[id] = await region(i + 1, DELAYS_MS[id]);
    for (const relay of [origin, ...edges]) {
      relay.host = relay.host.replace("127.0.0.1", `10.251.${i + 1}.2`);
    }
  }
} else if (mode !== "loopback") {
  throw new Error("usage: latency.mjs loopback | netem");
}

const dir = mkdtempSync(path.join(process.env.RELAY_TREE_DIR ?? tmpdir(), "relay-latency-"));
prepare(dir, description);
const tree = new LocalTree(dir, description, { prefix: (part) => enter[part] ?? [] });
try {
  const ids = ["home", ...tree.relays.map((relay) => relay.id)];
  for (const id of ids) await tree.start(id);
  tree.publish(broadcast);
  await sleep(3_000);
  const load = loadavg()[0].toFixed(1);
  const watched = await Promise.all(
    ids.map((id) => tree.watch([id], { broadcast, ms: SECONDS * 1000 })),
  );
  const viewer = Object.fromEntries(ids.map((id, i) => [id, watched[i][0]]));
  console.log(`${mode}, ${SECONDS - SETTLE_MS / 1000} s, load average ${load}\n`);
  console.log("| Hop | Mean ms | Median | 95th percentile | Pictures |");
  console.log("| --- | ---: | ---: | ---: | ---: |");
  for (const { id, origin, edges } of description.regions) {
    const link = mode === "netem" ? ` (${DELAYS_MS[id]} ms each way)` : "";
    console.log(`| home to ${origin.id}${link} | ${between(viewer.home, viewer[origin.id])} |`);
    for (const edge of edges) {
      console.log(
        `| ${origin.id} to ${edge.id} | ${between(viewer[origin.id], viewer[edge.id])} |`,
      );
    }
  }
} catch (error) {
  for (const relay of ["home", "eu-origin"]) {
    process.stderr.write(readFileSync(path.join(dir, `logs/${relay}.log`), "utf8").slice(-2000));
  }
  throw error;
} finally {
  await tree.stopAll();
  rmSync(dir, { recursive: true });
}
process.exit(0);
