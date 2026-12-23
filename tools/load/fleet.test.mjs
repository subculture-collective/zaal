// The run over several machines, without any viewers: who watches what, how the
// workers' counts become one report, and that a worker never outlives the run.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { assign, spread } from "./plan.mjs";
import { clock, figures, markdown } from "./summary.mjs";
import { verdict } from "./verdict.mjs";

const count = (list) => {
  const counts = {};
  for (const i of list) counts[i] = (counts[i] ?? 0) + 1;
  return counts;
};

test("shares follow the weights and add up", () => {
  assert.deepEqual(spread(5_000, [3, 1]), [3_750, 1_250]);
  assert.deepEqual(spread(10, [1, 1, 1]), [3, 4, 3]);
  assert.deepEqual(spread(10, [0, 1]), [0, 10]);
});

test("viewers are spread by weight and evenly over the targets, the tiers mixed", () => {
  const hosts = [
    { name: "a", weight: 3 },
    { name: "b", weight: 1 },
  ];
  const targets = [{ tier: "moq" }, { tier: "moq" }, { tier: "hls" }];
  const [a, b] = assign({ hosts, targets, viewers: 400, hlsShare: 0.25 });
  assert.deepEqual([a.length, b.length], [300, 100]);
  assert.deepEqual(count([...a, ...b]), { 0: 150, 1: 150, 2: 100 });
  // One in four on LL-HLS from the start, not after the MoQ viewers.
  assert.equal(count(a.slice(0, 100))[2], 25);
});

test("a target with hosts is watched from those only", () => {
  const hosts = ["eu", "us"].map((name) => ({ name, weight: 1 }));
  const targets = [
    { tier: "moq", hosts: ["eu"] },
    { tier: "moq", hosts: ["us"] },
    { tier: "hls", hosts: ["us"] },
  ];
  const [eu, us] = assign({ hosts, targets, viewers: 20, hlsShare: 0.5 });
  assert.deepEqual([count(eu), count(us)], [{ 0: 5 }, { 1: 5, 2: 10 }]);
  assert.throws(
    () => assign({ hosts: [hosts[0]], targets, viewers: 20, hlsShare: 0.5 }),
    /no host has a target/,
  );
});

test("a clock is read off the quickest pings of both halves of the run", () => {
  const readings = [
    { at: 0, rtt: 1, offset: 100 },
    { at: 10, rtt: 40, offset: 119 },
    { at: 90, rtt: 3, offset: 90 },
    { at: 100, rtt: 2, offset: 104 },
  ];
  // Half the longer round trip, and half of what it drifted.
  assert.deepEqual(clock(readings), { offset: 102, error: 3 });
  assert.deepEqual(clock(readings.slice(0, 1)), { offset: 100, error: 0.5 });
  assert.equal(clock([]), undefined);
});

const stats = (changes = {}) => ({
  playing: 0,
  asked: 0,
  started: 0,
  rejoins: 0,
  startupMs: {},
  latencyMs: {},
  bytes: 0,
  stalls: 0,
  stallMs: {},
  stallsPerViewer: {},
  freezesPerViewer: {},
  longestFreezeMs: {},
  watchedMs: 0,
  stalledMs: 0,
  skippedMs: 0,
  errors: {},
  ...changes,
});

test("percentiles are of all the samples, each machine's moved to one clock", () => {
  const quick = stats({
    started: 9,
    latencyMs: { 10: 90 },
    stallsPerViewer: { 0: 9 },
    freezesPerViewer: { 0: 7, 1: 2 },
    longestFreezeMs: { 0: 7, 900: 2 },
  });
  const slow = stats({
    started: 1,
    // This machine's clock is 1,000 ms ahead of the source's.
    latencyMs: { 1500: 4, 1900: 6 },
    stalls: 2,
    stallsPerViewer: { 2: 1 },
    freezesPerViewer: { 3: 1 },
    longestFreezeMs: { 2400: 1 },
    errors: { "failed to connect": 3 },
  });
  const merged = figures([
    { asked: 9, stats: quick, shift: 0 },
    { asked: 2, stats: slow, shift: -1_000 },
  ]);
  assert.deepEqual(merged.latencyMs, { p50: 10, p95: 900, p99: 900, max: 900 });
  assert.deepEqual([merged.started, merged.failed, merged.samples], [10, 1, 100]);
  assert.deepEqual([merged.stalledViewers, merged.mostStallsOfAViewer], [1, 2]);
  assert.deepEqual(
    [merged.freezesPerViewer, merged.longestFreezeMs.max],
    [{ 0: 7, 1: 2, 3: 1 }, 2_400],
  );
  assert.deepEqual(merged.errors, [{ message: "failed to connect", count: 3 }]);
});

test("the verdict names the target that was missed, and prices each tier's bytes", () => {
  const tier = (name, latency, mediaMbps) => ({
    name,
    tier: name,
    total: true,
    asked: 100,
    started: 100,
    failed: 0,
    latencyMs: { p95: latency },
    startupMs: { p95: 100 },
    mediaMbps,
  });
  const report = { viewers: [tier("moq", 999, 300), tier("hls", 4_000, 100)] };
  const chat = {
    connections: 10,
    complete: 10,
    lost: 0,
    deliveryMs: { p95: 499 },
  };
  const { rows, viewerHour } = verdict({
    report,
    chat,
    relayTb: 2,
    cdnTb: 5,
    overhead: 1,
  });
  assert.deepEqual(
    rows.filter(([, , , met]) => !met).map(([what]) => what),
    ["hls latency, p95"],
  );
  // 0.135 TB from relays and 0.045 from the CDN, for 200 viewers.
  assert.equal(viewerHour.toFixed(6), ((0.135 * 2 + 0.045 * 5) / 200).toFixed(6));
});

/**
 * Stands in for the Rust worker, which `make check-load` tests by itself: it says when
 * it runs, and answers as worker.rs describes. `./worker` is then this file.
 */
const FAKE = `#!${process.execPath}
const { createInterface } = require("node:readline");
const say = (line) => console.log(JSON.stringify(line));
const stats = ${JSON.stringify(stats({ asked: 5, started: 5, latencyMs: { 40: 10 } }))};
const report = (done) => say({ done, at: Date.now(), groups: [stats], machine: { cpuS: 1, machineCpuS: 1, rssMb: 1, files: 1, udpDrops: 0, received: 0 } });
require("node:fs").writeFileSync(process.env.FAKE_PID, String(process.pid));
say({ hello: { cpus: 2 } });
createInterface({ input: process.stdin }).on("line", (line) => {
  const { ping, start, stop } = JSON.parse(line);
  if (ping) say({ pong: ping, at: Date.now() });
  if (start) {
    setInterval(() => report(false), 200);
    setTimeout(() => { report(true); process.exit(); }, start.until - Date.now());
  }
  if (stop) { report(true); process.exit(); }
}).on("close", () => process.exit());
`;

/** Runs fleet.mjs with the fake worker, in a directory of its own. */
function fleet(t, ...args) {
  const dir = mkdtempSync(path.join(tmpdir(), "zaal-fleet-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const worker = path.join(dir, "fake");
  writeFileSync(worker, FAKE);
  chmodSync(worker, 0o755);
  const pid = path.join(dir, "pid");
  const command = [
    fileURLToPath(new URL("fleet.mjs", import.meta.url)),
    ...["--worker", worker, "--remote-dir", dir, "--out", path.join(dir, "out")],
    ...["--relay", "http://127.0.0.1:1", "--broadcast", "a.hang", "--viewers", "5"],
    ...["--ramp", "0", "--settle", "0", ...args],
  ];
  const child = spawn(process.execPath, command, {
    env: { ...process.env, FAKE_PID: pid },
    stdio: "ignore",
  });
  const closed = new Promise((resolve) => child.on("close", resolve));
  const until = async (what, ready) => {
    for (let i = 0; !ready(); i++) {
      if (i > 200) throw new Error(`timed out waiting for ${what}`);
      await sleep(50);
    }
  };
  const alive = () => {
    try {
      process.kill(Number(readFileSync(pid, "utf8")), 0);
      return true;
    } catch {
      return false;
    }
  };
  const left = () => readdirSync(dir).filter((name) => name.startsWith("zaal-load."));
  const report = () => JSON.parse(readFileSync(path.join(dir, "out/report.json"), "utf8"));
  const timeline = path.join(dir, "out/timeline.jsonl");
  const watching = () => existsSync(timeline) && readFileSync(timeline, "utf8").length > 0;
  return { child, closed, until, alive, left, report, watching };
}

test("a run ends with a report and nothing left on the host", async (t) => {
  const run = fleet(t, "--duration", "1");
  assert.equal(await run.closed, 0);
  const { viewers, failures, machines } = run.report();
  assert.deepEqual([viewers[0].started, viewers[0].latencyMs.p99, failures], [5, 40, []]);
  assert.equal(machines[0].cpus, 2);
  assert.match(markdown(run.report()), /\| MoQ \| 5\/5 \| 0 \|/);
  assert.deepEqual([run.alive(), run.left()], [false, []]);
});

test("a command given with --at runs during the run, and the report says so", async (t) => {
  const run = fleet(t, "--duration", "1", "--at", "0.2=true", "--at", "0.4=exit 3");
  assert.equal(await run.closed, 1);
  const { run: ran, failures } = run.report();
  assert.deepEqual(
    ran.events.map((e) => [e.command, e.failed]),
    [
      ["true", undefined],
      ["exit 3", true],
    ],
  );
  // A timer may fire up to a millisecond early, and a busy machine is late with it.
  assert.ok(ran.events[0].at > 0.19);
  assert.match(failures[0], /^exit 3: /);
});

test("Ctrl-C stops the workers and still reports", async (t) => {
  const run = fleet(t, "--duration", "600");
  await run.until("the run", run.watching);
  run.child.kill("SIGINT");
  assert.equal(await run.closed, 130);
  assert.equal(run.report().run.interrupted, true);
  assert.deepEqual([run.alive(), run.left()], [false, []]);
});

test("workers do not outlive a coordinator that is killed", async (t) => {
  const run = fleet(t, "--duration", "600");
  await run.until("the run", run.watching);
  assert.equal(run.left().length, 1);
  run.child.kill("SIGKILL");
  await run.closed;
  await run.until("the worker to stop", () => !run.alive() && run.left().length === 0);
});
