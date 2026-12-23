// The figures of a run over several machines (fleet.mjs), from what its workers
// (viewer/src/worker.rs) report. README.md defines each figure.
import { Histogram } from "./meter.mjs";

/**
 * A machine's clock minus the coordinator's, from `{ at, rtt, offset }` readings, one
 * per ping: `at` is when it was taken, and a reply took `rtt` ms there and back. The
 * machine read its clock somewhere within the round trip, so a reading is off by half
 * of that at most, and the quickest ping is the best. One is taken from each half of
 * the run, because clocks drift: the offset is between the two, give or take `error`.
 */
export function clock(readings) {
  if (readings.length === 0) return undefined;
  const middle = (readings[0].at + readings.at(-1).at) / 2;
  const best = (list) => list.reduce((a, b) => (b.rtt < a.rtt ? b : a));
  const early = best(readings.filter((r) => r.at <= middle));
  const later = readings.filter((r) => r.at > middle);
  const late = later.length > 0 ? best(later) : early;
  return {
    offset: (early.offset + late.offset) / 2,
    error: Math.max(early.rtt, late.rtt) / 2 + Math.abs(early.offset - late.offset) / 2,
  };
}

const spread = (histogram) => ({
  p50: histogram.quantile(0.5),
  p95: histogram.quantile(0.95),
  p99: histogram.quantile(0.99),
  max: histogram.quantile(1),
});

/**
 * The figures of some groups of viewers together. Each part is `{ asked, stats,
 * shift }`: how many viewers it should have had, a worker's counts, and what to add
 * to its latencies for its clock, and `mbps`, the media they received. The
 * distributions are added up before a percentile is read off them.
 */
export function figures(parts) {
  const latency = new Histogram();
  const startup = new Histogram();
  const stallLength = new Histogram();
  const stallsPerViewer = new Histogram();
  const freezesPerViewer = new Histogram();
  const longestFreeze = new Histogram();
  const errors = new Map();
  for (const { stats, shift } of parts) {
    latency.merge(stats.latencyMs, shift);
    startup.merge(stats.startupMs);
    stallLength.merge(stats.stallMs);
    stallsPerViewer.merge(stats.stallsPerViewer);
    freezesPerViewer.merge(stats.freezesPerViewer);
    longestFreeze.merge(stats.longestFreezeMs);
    for (const [message, count] of Object.entries(stats.errors))
      errors.set(message, (errors.get(message) ?? 0) + count);
  }
  const sum = (value) => parts.reduce((total, part) => total + value(part), 0);
  const watched = sum((p) => p.stats.watchedMs);
  const asked = sum((p) => p.asked);
  const started = sum((p) => p.stats.started);
  return {
    asked,
    started,
    failed: asked - started,
    rejoins: sum((p) => p.stats.rejoins),
    startupMs: spread(startup),
    latencyMs: spread(latency),
    samples: latency.size,
    mediaMbps: sum((p) => p.mbps ?? 0),
    stalls: sum((p) => p.stats.stalls),
    stallMs: spread(stallLength),
    stalledViewers: stallsPerViewer.size - (stallsPerViewer.counts.get(0) ?? 0),
    mostStallsOfAViewer: stallsPerViewer.quantile(1) ?? 0,
    freezesPerViewer: Object.fromEntries(
      [...freezesPerViewer.counts].sort(([a], [b]) => Number(a) - Number(b)),
    ),
    longestFreezeMs: spread(longestFreeze),
    stalledShare: watched ? sum((p) => p.stats.stalledMs) / watched : undefined,
    skippedShare: watched ? sum((p) => p.stats.skippedMs) / watched : undefined,
    errors: [...errors].sort((a, b) => b[1] - a[1]).map(([message, count]) => ({ message, count })),
  };
}

/** What a machine spent between two of its reports, and that for 1,000 viewers. */
export function machine(first, last, cpus, viewers) {
  const seconds = (last.at - first.at) / 1000;
  const rate = (name) => (last.machine[name] - first.machine[name]) / seconds;
  const cores = rate("cpuS");
  const received = (rate("received") * 8) / 1e6;
  const media = (report) => report.groups.reduce((sum, group) => sum + group.bytes, 0);
  const per = (value) => (viewers ? (value * 1000) / viewers : undefined);
  return {
    cpus,
    viewers,
    workerCores: cores,
    machineCores: rate("machineCpuS"),
    memoryMb: last.machine.rssMb,
    files: last.machine.files,
    udpDrops: last.machine.udpDrops - first.machine.udpDrops,
    receivedMbps: received,
    mediaMbps: ((media(last) - media(first)) * 8) / 1e6 / seconds,
    per1000Viewers: {
      cores: per(cores),
      memoryMb: per(last.machine.rssMb),
      files: per(last.machine.files),
    },
  };
}

const number = (value, digits = 0) =>
  value === undefined ? "–" : value.toLocaleString("en-US", { maximumFractionDigits: digits });
const percent = (value) => (value === undefined ? "–" : `${(value * 100).toFixed(2)}%`);
const table = (head, rows) =>
  [head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");

/** The report as Markdown, from the object that is also written as JSON. */
export function markdown({ run, viewers, machines, failures }) {
  const freezes = ({ 0: _, 1: once = 0, ...more }) =>
    `${number(once)} / ${number(Object.values(more).reduce((all, n) => all + n, 0))}`;
  const three = ({ p50, p95, p99 }) => [p50, p95, p99].map((ms) => number(ms)).join(" / ");
  const rows = viewers.map((v) => [
    v.name,
    `${number(v.started)}/${number(v.asked)}`,
    number(v.failed),
    three(v.startupMs),
    three(v.latencyMs),
    `${number(v.stalls)} (${number(v.stalledViewers)})`,
    freezes(v.freezesPerViewer),
    number(v.longestFreezeMs.max),
    percent(v.stalledShare),
    percent(v.skippedShare),
    number(v.rejoins),
  ]);
  const totals = viewers.filter((v) => v.total);
  const sum = (name) => totals.reduce((all, v) => all + v[name], 0);
  const errors = totals.flatMap((v) =>
    v.errors.slice(0, 10).map((e) => `- ${v.name}: ${number(e.count)} × ${e.message}`),
  );
  return `# Load test from ${machines.filter((m) => m.viewers > 0).length} machines, ${run.startedAt}

${number(run.viewers)} viewers (${number(run.moqViewers)} MoQ, ${number(run.hlsViewers)} LL-HLS) of ${run.streams} stream${run.streams === 1 ? "" : "s"} on ${run.servers.join(", ")}: ${number(sum("started"))} started, ${number(sum("failed"))} failed.
Measured for ${number(run.durationS, 1)} s after a ${run.rampS} s ramp and ${run.settleS} s of settling${run.interrupted ? "; **stopped early**" : ""}.
${(run.events ?? []).map((e) => `\n- ${e.failed ? "**Failed** at" : "At"} ${number(e.at, 1)} s: \`${e.command}\``).join("")}

${table(
  [
    "Viewers",
    "Started",
    "Failed",
    "Start-up p50 / p95 / p99 (ms)",
    "Latency p50 / p95 / p99 (ms)",
    "Stalls (viewers)",
    "Froze once / more often",
    "Longest freeze (ms)",
    "Time stalled",
    "Media skipped",
    "Rejoins",
  ],
  rows,
)}

${table(
  [
    "Machine",
    "Viewers",
    "Worker's cores",
    "Machine's cores busy",
    "Memory (MB)",
    "Files",
    "UDP drops",
    "Received (Mbit/s)",
    "Clock against the source's (ms)",
  ],
  machines.map((m) => [
    m.name,
    number(m.viewers),
    number(m.workerCores, 2),
    `${number(m.machineCores, 1)} of ${m.cpus}`,
    number(m.memoryMb),
    number(m.files),
    number(m.udpDrops),
    number(m.receivedMbps),
    `${m.clock.offset.toFixed(1)} ± ${m.clock.error.toFixed(1)}`,
  ]),
)}

- **Latency** is from a frame's capture (MoQ), or the capture of a part's first frame (LL-HLS), to the viewer having it, on the clock of ${run.source}. It is wrong by the clock error above at most, besides that of the stream's own capture times.
- **Percentiles** are of all the samples of the row's viewers, not averages of their percentiles.
- **Stalls** are those of a player holding ${run.bufferMs.moq} ms (MoQ) or ${run.bufferMs.hls} ms (LL-HLS) of media. A **freeze** is a picture that stood still for over 200 ms, by a stall or because the viewer was away and missed what came next.

## Errors

${errors.length ? errors.join("\n") : "None."}
${failures.length ? `\n## The run failed\n\n${failures.map((f) => `- ${f}`).join("\n")}\n` : ""}`;
}
