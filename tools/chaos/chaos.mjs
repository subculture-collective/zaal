// The chaos suite: takes away one part of the platform at a time while people watch or chat,
// each time on a stack of its own on this machine, and reports how long it took them to recover
// against a threshold. Fails when one is exceeded. `make chaos` builds what it needs;
// README.md has the thresholds and why each is what it is.
import { mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { failCdn } from "./cdn.mjs";
import { killGateway } from "./chat.mjs";
import { exceeded, table } from "./impact.mjs";
import { failRelay } from "./relay.mjs";
import { stopTranscoder } from "./transcoder.mjs";

/**
 * What each failure is run with; `notYet` is why one cannot be, and `byName` why one runs only
 * when it is asked for.
 */
const failures = {
  relay: { run: failRelay },
  "relay-frozen": { run: failRelay },
  "relay-overloaded": { run: failRelay, byName: "players do not leave a slow relay in time" },
  cdn: { run: failCdn },
  "cdn-frozen": { run: failCdn },
  chat: { run: killGateway },
  transcoder: { run: stopTranscoder },
  "transcoder-vanished": { run: stopTranscoder },
  "transcoder-ll-hls": { notYet: "a standby does not keep LL-HLS viewers playing yet, see #87" },
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    viewers: { type: "string", default: "200" },
    players: { type: "string", default: "3" },
    connections: { type: "string", default: "3000" },
    seconds: { type: "string", default: "20" },
    port: { type: "string", default: "4900" },
    slow: { type: "boolean", default: false },
    out: { type: "string" },
  },
});
const whole = (name, min) => {
  const value = Number(values[name]);
  if (!Number.isInteger(value) || value < min) throw new Error(`--${name}: need ${min} or more`);
  return value;
};
const options = {
  viewers: whole("viewers", 1),
  players: whole("players", 1),
  connections: whole("connections", 3),
  // Players may take 6.5 s, and must be seen to play on after that.
  seconds: whole("seconds", 10),
  port: whole("port", 1024),
  slow: values.slow,
};
const all = Object.keys(failures);
const names = positionals.length > 0 ? positionals : all.filter((name) => !failures[name].byName);
for (const name of names) {
  if (!failures[name]) {
    throw new Error(`no failure ${name}; there are ${all.join(", ")}`);
  }
}

const startedAt = new Date().toISOString();
const root = fileURLToPath(new URL("../..", import.meta.url));
const out = path.resolve(
  values.out ?? path.join(root, ".tools/chaos", startedAt.replace(/[:.]/g, "-")),
);
mkdirSync(out, { recursive: true });
const rows = [];
const reasons = [];
for (const name of names) {
  const { run, notYet } = failures[name];
  if (notYet) {
    rows.push({ failure: name, notYet });
    continue;
  }
  console.error(`chaos: ${name}, load average ${loadavg()[0].toFixed(0)}`);
  const dir = path.join(out, name);
  mkdirSync(dir, { recursive: true });
  try {
    for (const row of await run(name, { ...options, dir })) {
      rows.push(row);
      reasons.push(...exceeded(row).map((reason) => `${name}, ${row.who}: ${reason}`));
    }
  } catch (error) {
    // The others are still worth knowing.
    rows.push({ failure: name, unmeasured: true });
    reasons.push(`${name} could not be measured: ${error.message.split("\n")[0]}`);
    writeFileSync(path.join(dir, "error.txt"), `${error.stack}\n`);
  }
}

const apart = positionals.length > 0 ? [] : all.filter((name) => failures[name].byName);
const missing = rows.filter((row) => row.notYet);
const missed = rows.flatMap((row) => row.detail?.missed ?? []).sort((a, b) => a - b);
const report = [
  `# Chaos run, ${startedAt}`,
  "",
  `One machine with ${availableParallelism()} CPUs.${options.slow ? " Recovery was made too slow on purpose (--slow)." : ""}`,
  "",
  table(rows),
  "",
  ...(missed.length > 0
    ? [
        `Chat history gives a returning viewer the last 50 messages. It left out ${missed[Math.floor(missed.length / 2)]} in the median and ${missed.at(-1)} at most, at 50 a second.`,
        "",
      ]
    : []),
  ...missing.map((row) => `- NOT YET, and not a pass: ${row.failure}. ${row.notYet}.`),
  ...apart.map((name) => `- NOT RUN, ask for it by name: ${name}. ${failures[name].byName}.`),
  ...reasons.map((reason) => `- FAIL: ${reason}`),
].join("\n");
writeFileSync(path.join(out, "report.md"), `${report}\n`);
// Infinity, for a viewer who never recovered, has no JSON.
const plain = (_, value) => (value === Infinity ? "never" : value);
writeFileSync(path.join(out, "report.json"), JSON.stringify({ startedAt, options, rows }, plain));
console.log(report);
console.error(`\nchaos: report in ${path.relative(process.cwd(), out)}`);
// A failure asked for by name that cannot be run is an error too.
process.exit(reasons.length > 0 || missing.length === rows.length ? 1 : 0);
