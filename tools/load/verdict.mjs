// Holds a run of make load-fleet, and the chat test that ran beside it, against the targets of
// docs/architecture-plan.md §1, and prices a viewer's hour from the media the viewers received.
//
//   node tools/load/verdict.mjs --run <make load-fleet's --out> [--chat <CHAT_LOAD_OUT>]
//
// The exit status is 1 if a target was missed. See docs/scale-tests.md.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** Slowest allowed, in ms: 95 of 100 viewers or messages must be faster. */
const TARGETS = {
  moq: { latency: 1000, startup: 1500 },
  hls: { latency: 4000, startup: 3000 },
  chat: 500,
};

/** The rows of the table, each `[what, target, measured, met]`, and the dollars. */
export function verdict({ report, chat, relayTb, cdnTb, overhead }) {
  const rows = [];
  const below = (what, limit, value) =>
    rows.push([
      what,
      `< ${limit} ms`,
      value === undefined ? "–" : `${Math.round(value)} ms`,
      value < limit,
    ]);
  let dollars = 0;
  let viewers = 0;
  for (const tier of report.viewers.filter((v) => v.total)) {
    below(`${tier.name} latency, p95`, TARGETS[tier.tier].latency, tier.latencyMs.p95);
    below(`${tier.name} start-up, p95`, TARGETS[tier.tier].startup, tier.startupMs.p95);
    rows.push([
      `${tier.name} viewers with a picture`,
      `all ${tier.asked}`,
      `${tier.started}`,
      tier.failed === 0,
    ]);
    const terabytesAnHour = (tier.mediaMbps * overhead * 3600) / 8 / 1e6;
    dollars += terabytesAnHour * (tier.tier === "moq" ? relayTb : cdnTb);
    viewers += tier.started;
  }
  if (chat) {
    below("Chat delivery, p95", TARGETS.chat, chat.deliveryMs.p95);
    rows.push([
      "Chat connections with every message",
      `all ${chat.connections}`,
      `${chat.complete}, ${chat.lost} lost`,
      chat.complete === chat.connections && chat.lost === 0,
    ]);
  }
  return { rows, viewerHour: dollars / viewers };
}

function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "string" },
      chat: { type: "string" },
      // Dollars for a terabyte sent: relays rented by the month at a fifth of their capacity, and
      // the cheapest CDN price of docs/research/300k-sizing-2026-12.md. A flat-rate relay costs
      // less for each terabyte the busier it is.
      "relay-tb": { type: "string", default: "2.74" },
      "cdn-tb": { type: "string", default: "5" },
      // What packets add to media, measured on a stream of 3 Mbit/s. Small streams have more.
      overhead: { type: "string", default: "1.14" },
    },
  });
  if (!values.run) throw new Error("--run is missing: the --out of make load-fleet");
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  const { rows, viewerHour } = verdict({
    report: read(path.join(values.run, "report.json")),
    chat: values.chat ? read(values.chat) : undefined,
    relayTb: Number(values["relay-tb"]),
    cdnTb: Number(values["cdn-tb"]),
    overhead: Number(values.overhead),
  });
  console.log("| | Target | Measured | Met |\n| --- | --- | --- | --- |");
  for (const [what, target, measured, met] of rows)
    console.log(`| ${what} | ${target} | ${measured} | ${met ? "yes" : "**no**"} |`);
  console.log(
    `\nA viewer's hour of this stream: $${viewerHour.toFixed(5)}, at $${values["relay-tb"]} a TB from relays and $${values["cdn-tb"]} from a CDN.`,
  );
  return rows.every(([, , , met]) => met) ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
