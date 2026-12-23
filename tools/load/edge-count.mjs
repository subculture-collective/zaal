// How many requests an LL-HLS edge (deploy/hlsedge) sends its origin while many viewers watch
// one stream through it: headless viewers (hls-viewers.mjs) for a while, and the edge's own
// counters before and after.
//
// Usage: node edge-count.mjs --url <playlist at the edge> --metrics <edge's /metrics URL>
//        [--viewers 200] [--seconds 60] [--ramp 5]
import { spawn } from "node:child_process";
import { once } from "node:events";
import { loadavg } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** The edge's counters: a Map of `name{labels}` to value. */
export function parseCounters(text) {
  const counters = new Map();
  for (const line of text.split("\n")) {
    const [, name, value] = /^(switchtv_hlsedge_\S+) (\S+)$/.exec(line) ?? [];
    if (name) counters.set(name, Number(value));
  }
  return counters;
}

/** What `name` counted between two readings, summed by the value of its `label`. */
export function counted(before, after, name, label) {
  const sums = {};
  for (const [key, value] of after) {
    if (!key.startsWith(`${name}{`)) continue;
    const group = new RegExp(`${label}="([^"]*)"`).exec(key)?.[1];
    const grew = value - (before.get(key) ?? 0);
    if (group && grew > 0) sums[group] = (sums[group] ?? 0) + grew;
  }
  return sums;
}

const total = (sums) => Object.values(sums).reduce((a, b) => a + b, 0);

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      metrics: { type: "string" },
      viewers: { type: "string", default: "200" },
      seconds: { type: "string", default: "60" },
      ramp: { type: "string", default: "5" },
    },
  });
  const read = async () => parseCounters(await (await fetch(values.metrics)).text());
  const [viewers, seconds, ramp] = [values.viewers, values.seconds, values.ramp].map(Number);
  // Everyone has joined and is waiting for the next part before the count starts.
  const from = Date.now() + (ramp + 5) * 1000;
  const until = from + (seconds + 1) * 1000;
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("hls-viewers.mjs", import.meta.url)),
      ...["--url", values.url, "--viewers", String(viewers)],
      ...["--ramp-ms", String(ramp * 1000), "--until-ms", String(until)],
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const seen = { media: 0, error: 0 };
  const watching = new Set();
  const delays = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    const [kind, viewer, a, , arrival] = line.split("\t");
    if (Date.now() < from || kind === "start") return;
    seen[kind]++;
    if (kind === "error" && seen.error < 5) console.error(line);
    if (kind !== "media") return;
    watching.add(viewer);
    delays.push(Number(arrival) - Number(a));
  });
  const exited = once(child, "exit");
  await sleep(from - Date.now());
  const before = await read();
  await sleep(seconds * 1000);
  const after = await read();
  await exited;
  const requests = counted(before, after, "switchtv_hlsedge_requests_total", "result");
  const origin = counted(before, after, "switchtv_hlsedge_origin_requests_total", "kind");
  delays.sort((a, b) => a - b);
  const at = (q) => Math.round(delays[Math.floor(q * (delays.length - 1))]);
  console.log(
    JSON.stringify(
      {
        viewers: watching.size,
        seconds,
        requestsPerSecond: Number((total(requests) / seconds).toFixed(1)),
        requests,
        originRequestsPerSecond: Number((total(origin) / seconds).toFixed(1)),
        origin,
        partsReceived: seen.media,
        errors: seen.error,
        captureToReceiptMs: { median: at(0.5), p95: at(0.95), max: at(1) },
        load: loadavg()[0].toFixed(1),
      },
      null,
      2,
    ),
  );
}
