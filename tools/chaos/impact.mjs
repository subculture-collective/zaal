// What a failure did to those who were watching, and whether that is within its threshold.
// README.md defines each figure.
import { FREEZE_MS } from "../load/meter.mjs";

/** How long an LL-HLS player goes on with what it has: HLS_HOLD in web/player, 2.5 s behind live. */
export const HLS_BUFFER_MS = 2_500;

/** The smallest of `values` that at least a share `q` of them do not exceed. */
export function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}

/**
 * The arrival times of the pictures that were captured later than all before them. A relay
 * sends a viewer who joins again what it still has, which may be a picture they have seen.
 */
export function newPictures(pictures) {
  const seen = [];
  let newest = -Infinity;
  for (const { capture, arrival } of pictures) {
    if (Number(capture) <= newest) continue;
    newest = Number(capture);
    seen.push(arrival);
  }
  return seen;
}

/**
 * One viewer of a picture, from the times (Unix ms, in order) of the pictures they saw.
 * `stillMs` is the longest wait for a new one that ended after the failure. `recoveredMs` is
 * from the failure to the end of the last wait long enough to be seen as a stall: 0 when there
 * was none, and Infinity when the picture stood still at the end. `stalls` are those waits: when
 * each began, in ms after the failure, and how long it took.
 */
export function pictureImpact(times, failedAt, until) {
  let stillMs = 0;
  let recoveredMs = 0;
  const stalls = [];
  let last = times.findLast((at) => at <= failedAt) ?? failedAt;
  for (const at of [...times.filter((at) => at > failedAt && at <= until), until]) {
    stillMs = Math.max(stillMs, at - last);
    if (at - last > FREEZE_MS) {
      stalls.push({ after: Math.round(last - failedAt), ms: Math.round(at - last) });
      recoveredMs = at === until ? Infinity : at - failedAt;
    }
    last = at;
  }
  return { stillMs: Math.round(stillMs), recoveredMs: Math.round(recoveredMs), stalls };
}

/**
 * Why a row of the report does not pass, or nothing. Its `limit` is on `recoveredMs`, and on
 * `stillMs` where that is another figure, for the `share` of the viewers it gives, 1 for all.
 * Nobody may be left without. `problems` are what else the failure's own code found wrong.
 */
export function exceeded({ recoveredMs, stillMs, lost = 0, limit, problems = [] }) {
  const reasons = [...problems];
  const never = recoveredMs.filter((ms) => ms === Infinity).length;
  if (recoveredMs.length === 0) reasons.push("nobody was measured");
  if (never > 0) reasons.push(`${never} of ${recoveredMs.length} never recovered`);
  const who = limit.share === 1 ? "the slowest" : `the slowest of ${limit.share * 100}%`;
  const recovered = quantile(recoveredMs, limit.share);
  if (recovered > limit.recoveredMs && recovered !== Infinity) {
    reasons.push(`${who} took ${seconds(recovered)} to recover`);
  }
  const still = quantile(stillMs, limit.share);
  const stillLimit = limit.stillMs ?? limit.recoveredMs;
  if (still > stillLimit && still !== Infinity) reasons.push(`${who} waited ${seconds(still)}`);
  if (lost > 0) reasons.push(`${lost} messages lost`);
  return reasons;
}

const seconds = (ms) => {
  if (ms === undefined) return "–";
  return ms === Infinity ? "never" : `${(ms / 1000).toFixed(1)} s`;
};

/** The report's table: rows as a failure's code returns them, or only its `failure` and `unmeasured`. */
export function table(rows) {
  const head = [
    "Failure",
    "What fails",
    "Viewers",
    "Recovery p50 / p95 / max",
    "Longest still picture or chat gap",
    "Messages lost",
    "Threshold",
    "Load average",
    "Result",
  ];
  const cells = rows.map((row) => {
    if (row.unmeasured) return [row.failure, ...Array(7).fill("–"), "FAIL"];
    const { recoveredMs, stillMs, limit } = row;
    const spread = [0.5, 0.95, 1].map((q) => seconds(quantile(recoveredMs, q))).join(" / ");
    const within = `${limit.share === 1 ? "all" : `${limit.share * 100}%`} in ${seconds(limit.recoveredMs)}`;
    return [
      row.failure,
      row.fails,
      `${row.count ?? recoveredMs.length} ${row.who}`,
      spread,
      seconds(quantile(stillMs, 1)),
      row.lost ?? "–",
      limit.stillMs ? `${within}, still ${seconds(limit.stillMs)}` : within,
      row.load.toFixed(0),
      exceeded(row).length ? "FAIL" : "pass",
    ];
  });
  const line = (values) => `| ${values.join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...cells.map(line)].join("\n");
}
