// The load test over several machines: starts a worker (viewer/src/worker.rs) on each
// host over SSH, has them watch the relays and LL-HLS playlists it is given, and
// writes one report. Run it with `make load-fleet`; README.md here.
//
// A host needs nothing but a shell: the worker is copied to it for the run, and is
// gone afterwards. Its stdin, held by this process through SSH, keeps it alive.
import { exec, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { assign } from "./plan.mjs";
import { clock, figures, machine, markdown } from "./summary.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
/** Clock readings before the start, and again just before the end. */
const READINGS = 40;
const READING_MS = 50;
/** From telling the workers when to start until they do. */
const LEAD_MS = 1_000;
const HELLO_MS = 60_000;
/** A stopped worker gives up after 10 s by itself. */
const FAREWELL_MS = 15_000;

const { values } = parseArgs({
  options: {
    host: { type: "string", multiple: true, default: ["local"] },
    viewers: { type: "string", default: "1000" },
    targets: { type: "string" },
    relay: { type: "string", multiple: true, default: [] },
    broadcast: { type: "string", multiple: true, default: [] },
    hls: { type: "string", multiple: true, default: [] },
    "hls-share": { type: "string" },
    ramp: { type: "string", default: "30" },
    settle: { type: "string", default: "5" },
    duration: { type: "string", default: "60" },
    "moq-buffer": { type: "string", default: "300" },
    "hls-buffer": { type: "string", default: "1000" },
    "give-up": { type: "string", default: "5" },
    retry: { type: "string", default: "1" },
    "per-socket": { type: "string", default: "1" },
    at: { type: "string", multiple: true, default: [] },
    source: { type: "string", default: "local" },
    "remote-dir": { type: "string", default: "/tmp" },
    worker: {
      type: "string",
      default: path.join(root, "tools/load/viewer/target/release/switch-tv-load-viewer"),
    },
    out: { type: "string" },
  },
});
const number = (name, min, max = Number.MAX_SAFE_INTEGER) => {
  const value = Number(values[name]);
  if (!(value >= min && value <= max))
    throw new Error(`--${name}: ${values[name]} is out of range`);
  return value;
};

/** What there is to watch: the --targets file's, or every broadcast on every relay. */
function readTargets() {
  const listed = values.targets ? JSON.parse(readFileSync(values.targets, "utf8")) : {};
  const token = process.env.LOAD_TOKEN;
  const moq = values.relay.flatMap((url) =>
    values.broadcast.map((broadcast) => ({ url, broadcast, token })),
  );
  const targets = [
    ...[...(listed.moq ?? []), ...moq].map((t) => ({ ...t, tier: "moq", stream: t.broadcast })),
    ...[...(listed.hls ?? []), ...values.hls.map((url) => ({ url }))].map((t) => ({
      ...t,
      tier: "hls",
      // The same broadcast's playlist on another server is the same stream.
      stream: t.broadcast ?? /[^/]+\.hang(?=\/)/.exec(t.url)?.[0] ?? new URL(t.url).pathname,
    })),
  ];
  if (targets.length === 0)
    throw new Error("nothing to watch: give --targets, or --relay and --broadcast, or --hls");
  // One row in the report per server, not per stream.
  const servers = [...new Set(targets.map((t) => `${t.tier} ${new URL(t.url).host}`))];
  for (const target of targets)
    target.group = servers.indexOf(`${target.tier} ${new URL(target.url).host}`);
  return { targets, servers, tlsRoot: listed.tlsRoot };
}

/** What --at asks for: `<seconds into the measured part>=<shell command>`, each run once. */
function readEvents() {
  return values.at.map((text) => {
    const [, at, command] = /^([\d.]+)=(.+)$/s.exec(text) ?? [];
    if (!command) throw new Error(`--at: "${text}" is not <seconds>=<command>`);
    return { at: Number(at), command };
  });
}

const quote = (word) => `'${word.replaceAll("'", "'\\''")}'`;

/**
 * What runs on a host: takes the worker from stdin, whose size is the second
 * argument, into a directory of its own under the first, runs it and removes it.
 */
const SCRIPT = `
dir=$(mktemp -d "$1/zaal-load.XXXXXX") || exit 1
trap 'rm -rf "$dir"' EXIT
trap 'exit 1' HUP INT TERM
head -c "$2" >"$dir/worker"
[ "$(wc -c <"$dir/worker")" -eq "$2" ] || exit 1
chmod 700 "$dir/worker"
ulimit -n "$(ulimit -H -n)"
"$dir/worker" worker
`;

/** A worker on a host, `local` or anything ssh takes. */
class Worker {
  readings = [];
  /** The last report before the measured window, or the first of all, and the last. */
  before;
  last;
  done = false;
  #sent = new Map();
  #pings = 0;
  #hello = Promise.withResolvers();

  constructor(name, binary) {
    this.name = name;
    const args = ["-c", SCRIPT, "load", values["remote-dir"], String(binary.length)];
    const ssh = [
      ...["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ControlPath=none"],
      ...["-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=3", name],
      ["sh", ...args].map(quote).join(" "),
    ];
    // In a process group of its own, which Ctrl-C at the terminal does not reach: the
    // worker is to stop by being told to, and report.
    this.child = spawn(...(name === "local" ? ["sh", args] : ["ssh", ssh]), {
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.closed = new Promise((resolve) => this.child.on("close", resolve));
    this.child.on("error", (error) => this.#hello.reject(error));
    // A worker that has gone is noticed when it closes.
    this.child.stdin.on("error", () => {});
    let said = "";
    this.child.stderr.on("data", (data) => {
      said = `${said}${data}`.slice(-2_000);
    });
    this.closed.then((code) => {
      this.problem = `${name}: the worker ended (${code}) ${said.trim()}`.trim();
      this.#hello.reject(new Error(this.problem));
    });
    this.#hello.promise.catch(() => {});
    createInterface({ input: this.child.stdout }).on("line", (line) => this.#read(line));
    this.child.stdin.write(binary);
  }

  #read(line) {
    const now = performance.now();
    const message = JSON.parse(line);
    if (message.pong !== undefined) {
      const sent = this.#sent.get(message.pong);
      this.#sent.delete(message.pong);
      const at = (sent + now) / 2;
      this.readings.push({ at, rtt: now - sent, offset: message.at - at });
    } else if (message.hello) {
      this.cpus = message.hello.cpus;
      this.#hello.resolve();
    } else {
      if (!this.before || message.at <= this.window.from) this.before = message;
      // The one the machine's figures end with: the last before viewers began to leave.
      if (!this.after || message.at <= this.window.until) this.after = message;
      this.last = message;
      this.done = message.done;
      this.onReport(message);
    }
  }

  hello() {
    const late = sleep(HELLO_MS, undefined, { ref: false }).then(() => {
      throw new Error(`${this.name}: no worker after ${HELLO_MS / 1000} s`);
    });
    return Promise.race([this.#hello.promise, late]);
  }

  send(message) {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  ping() {
    this.#sent.set(++this.#pings, performance.now());
    this.send({ ping: this.#pings });
  }

  /** `at`, on this process's clock, by the worker's. */
  time(at) {
    return at + clock(this.readings).offset;
  }

  kill() {
    try {
      process.kill(-this.child.pid, "SIGKILL");
    } catch {
      // It has gone.
    }
  }
}

const failures = [];
const workers = [];
let interrupted = false;
const interrupt = Promise.withResolvers();
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(name, () => {
    if (interrupted) {
      // Closing their stdin stops the workers, only without a report.
      for (const worker of workers) worker.kill();
      process.exit(130);
    }
    console.error("fleet: stopping; once more to leave without a report");
    interrupted = true;
    interrupt.resolve();
  });
}
/** Waits, or less when the run is interrupted. */
const wait = (ms) => Promise.race([sleep(ms), interrupt.promise]);

async function readClocks() {
  for (let i = 0; i < READINGS && !interrupted; i++) {
    for (const worker of workers) worker.ping();
    await wait(READING_MS);
  }
}

async function main() {
  if (!existsSync(values.worker))
    throw new Error(`${values.worker} is missing; run through \`make load-fleet\``);
  const hosts = values.host.map((host) => {
    const [, name, weight] = /^(.+?)(?:=([\d.]+))?$/.exec(host);
    return { name, weight: Number(weight ?? 1) };
  });
  if (new Set(hosts.map((h) => h.name)).size < hosts.length)
    throw new Error("a host is listed twice; give it a larger weight instead");
  const { targets, servers, tlsRoot } = readTargets();
  const events = readEvents();
  const viewers = number("viewers", 1);
  const tiers = new Set(targets.map((t) => t.tier));
  const hlsShare = values["hls-share"]
    ? number("hls-share", 0, 1)
    : ({ moq: 0, hls: 1 }[tiers.size === 1 ? [...tiers][0] : ""] ?? 0.5);
  const [rampMs, settleMs, durationMs] = [
    number("ramp", 0),
    number("settle", 0),
    number("duration", 1),
  ].map((seconds) => seconds * 1000);
  // Whose clock the pictures are dated by. It needs a worker to read it.
  if (!hosts.some((h) => h.name === values.source)) hosts.push({ name: values.source, weight: 0 });
  const plans = assign({ hosts, targets, viewers, hlsShare });
  const bufferMs = { moq: number("moq-buffer", 0), hls: number("hls-buffer", 0) };

  const startedAt = new Date().toISOString();
  const out = path.resolve(
    values.out ?? path.join(root, ".tools/load", `fleet-${startedAt.replace(/[:.]/g, "-")}`),
  );
  mkdirSync(out, { recursive: true });
  const timeline = createWriteStream(path.join(out, "timeline.jsonl"));

  const binary = readFileSync(values.worker);
  console.log(
    `fleet: ${viewers} viewers from ${hosts.map((h, i) => `${h.name} (${plans[i].length})`).join(", ")}; ${out}`,
  );
  for (const { name } of hosts) workers.push(new Worker(name, binary));
  await Promise.race([Promise.all(workers.map((w) => w.hello())), interrupt.promise]);
  if (interrupted) return 130;
  for (const [i, worker] of workers.entries()) {
    worker.send({
      plan: {
        targets: targets.map(({ hosts: _, broadcast: __, ...target }) => target),
        viewers: plans[i],
        perSocket: number("per-socket", 1),
        moqBufferMs: bufferMs.moq,
        hlsBufferMs: bufferMs.hls,
        giveUpMs: number("give-up", 0.1) * 1000,
        ...(tlsRoot ? { tlsRoot } : {}),
        ...(values.retry === "never" ? {} : { retryMs: number("retry", 0) * 1000 }),
      },
    });
  }
  await readClocks();
  if (interrupted) return 130;

  const at = performance.now() + LEAD_MS;
  const from = at + rampMs + settleMs;
  const until = from + durationMs;
  for (const [i, worker] of workers.entries()) {
    const window = { from: worker.time(from), until: worker.time(until) };
    worker.window = window;
    const start = worker.time(at);
    worker.onReport = (report) => {
      for (const [group, stats] of report.groups.entries()) {
        const { playing, asked, started, rejoins, stalls, bytes, errors } = stats;
        if (asked === 0) continue;
        const seconds = Number(((report.at - start) / 1000).toFixed(1));
        const failed = Object.values(errors).reduce((a, b) => a + b, 0);
        const counts = { playing, asked, started, rejoins, stalls, errors: failed, bytes };
        const row = { seconds, machine: hosts[i].name, server: servers[group], ...counts };
        timeline.write(`${JSON.stringify(row)}\n`);
      }
    };
    worker.send({ start: { at: start, rampMs, ...window } });
    worker.closed.then(() => {
      if (!worker.done) failures.push(`lost during the run: ${worker.problem}`);
    });
  }
  for (const event of events) {
    const due = from + event.at * 1000 - performance.now();
    sleep(due, undefined, { ref: false }).then(() => {
      if (interrupted) return;
      event.at = (performance.now() - from) / 1000;
      console.log(`fleet: ${event.command}`);
      exec(event.command, (error) => {
        if (!error) return;
        event.failed = true;
        failures.push(`${event.command}: ${error.message}`);
      });
    });
  }
  const watching = (async () => {
    for (let second = 1; performance.now() < until && !interrupted; second++) {
      for (const worker of workers) worker.ping();
      if (second % 5 === 0) {
        const groups = workers.flatMap((w) => w.last?.groups ?? []);
        const sum = (name) => groups.reduce((total, g) => total + g[name], 0);
        console.log(
          `fleet: ${second} s: ${sum("playing")} playing of ${sum("asked")} begun, ${sum("rejoins")} rejoins, ${sum("stalls")} stalls`,
        );
      }
      await wait(1_000);
    }
  })();
  // The second set of readings ends with the window, while the workers still answer.
  await wait(until - performance.now() - READINGS * READING_MS - 500);
  await readClocks();
  await watching;
  const endedAt = Math.min(performance.now(), until);
  if (interrupted) for (const worker of workers) worker.send({ stop: true });
  // One that only had its clock read waits to be told.
  for (const [i, worker] of workers.entries())
    if (plans[i].length === 0) worker.send({ stop: true });
  await Promise.race([Promise.all(workers.map((w) => w.closed)), sleep(FAREWELL_MS)]);

  const clocks = workers.map((worker) => clock(worker.readings));
  const source = clocks[hosts.findIndex((h) => h.name === values.source)];
  const parts = workers.flatMap((worker, i) => {
    // An arrival by the worker's clock, less what that is ahead of the source's.
    const shift = -Math.round(clocks[i].offset - source.offset);
    const { before, after } = worker;
    return (worker.last?.groups ?? []).map((stats, group) => {
      const received = after?.groups[group].bytes - before?.groups[group].bytes;
      const asked = plans[i].filter((target) => targets[target].group === group).length;
      return {
        host: hosts[i].name,
        group,
        tier: servers[group].split(" ")[0],
        asked,
        stats,
        shift,
        mbps: (received * 8) / 1000 / (after?.at - before?.at) || 0,
      };
    });
  });
  const rows = [];
  const row = (name, chosen, extra) => {
    if (chosen.some((part) => part.asked > 0)) rows.push({ name, ...extra, ...figures(chosen) });
  };
  for (const [tier, label] of [
    ["moq", "MoQ"],
    ["hls", "LL-HLS"],
  ]) {
    const own = parts.filter((part) => part.tier === tier);
    row(label, own, { total: true, tier });
    for (const { name } of hosts) {
      const on = own.filter((part) => part.host === name);
      row(`${label} from ${name}`, on, { tier, machine: name });
    }
    const groups = [...new Set(own.map((part) => part.group))];
    for (const group of groups.length > 1 ? groups : []) {
      const server = servers[group];
      row(
        `${label} on ${server.split(" ")[1]}`,
        own.filter((p) => p.group === group),
        {
          tier,
          server,
        },
      );
    }
  }
  const run = {
    startedAt,
    viewers,
    moqViewers: rows.find((r) => r.total && r.tier === "moq")?.asked ?? 0,
    hlsViewers: rows.find((r) => r.total && r.tier === "hls")?.asked ?? 0,
    streams: new Set(targets.map((t) => t.stream)).size,
    servers,
    rampS: rampMs / 1000,
    settleS: settleMs / 1000,
    durationS: Math.max(0, (endedAt - from) / 1000),
    bufferMs,
    source: values.source,
    events,
    interrupted,
  };
  for (const r of rows.filter((r) => r.total && r.failed > 0))
    failures.push(`${r.name}: ${r.failed} viewers never got media`);
  const machines = workers.flatMap((worker, i) => {
    if (!worker.last) return [];
    const { offset, error } = clocks[i];
    const own = i === hosts.findIndex((h) => h.name === values.source);
    return {
      name: hosts[i].name,
      ...machine(worker.before, worker.after, worker.cpus, plans[i].length),
      // Of both clocks against this process's, and of whole milliseconds.
      clock: own
        ? { offset: 0, error: 0 }
        : { offset: offset - source.offset, error: error + source.error + 0.5 },
    };
  });
  const report = { run, viewers: rows, machines, failures: [...failures] };
  timeline.end();
  writeFileSync(path.join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(path.join(out, "report.md"), markdown(report));
  console.log(`\n${markdown(report)}\nfleet: report in ${out}`);
  if (interrupted) return 130;
  return failures.length ? 1 : 0;
}

let status = 1;
try {
  status = await main();
} catch (error) {
  console.error(`fleet: ${error.message}`);
} finally {
  // What is still there has been told to stop, or its stdin closes with this process.
  for (const worker of workers) worker.child.stdin.end();
  await Promise.race([
    Promise.all(workers.map((w) => w.closed)),
    sleep(FAREWELL_MS, undefined, { ref: false }),
  ]);
  for (const worker of workers) worker.kill();
}
process.exit(status);
