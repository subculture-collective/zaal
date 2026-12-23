// Fails the transcoder that serves a stream, while a standby waits: failTranscoder in
// services/transcode/failover.mjs, with a player on each rendition, and the load test's
// viewers beside them.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { failTranscoder } from "../../services/transcode/failover.mjs";
import { newPictures, pictureImpact } from "./impact.mjs";

const viewer = fileURLToPath(
  new URL("../load/viewer/target/release/switch-tv-load-viewer", import.meta.url),
);
const failures = {
  transcoder: { failure: "kill", fails: "the transcoder is killed (SIGKILL)" },
  "transcoder-vanished": {
    failure: "vanish",
    fails: "the transcoder's machine vanishes (every packet dropped)",
  },
};

export async function stopTranscoder(name, { viewers, seconds, slow, port, dir }) {
  const { failure, fails } = failures[name];
  const { load, failedAt, endedAt, alongside, groups, log, ...seen } = await failTranscoder({
    failure,
    seconds,
    port,
    standby: slow ? 0 : 1,
    // Without a standby a restart alone takes about a second.
    restart: !slow,
    // For decoding too. The GPU may be production's, and each start would open it again.
    encoder: "software",
    alongside: (where) => watch(viewers, dir, where),
  });
  writeFileSync(path.join(dir, "stack.log"), log());
  // As in failover.e2e.mjs: with neither, no transcoder was replaced.
  const missing = groups.some(({ renditions }) => renditions.some((r) => !r.timestamps.length));
  const noEffect = !missing && seen.viewers.every((v) => v.stalls.length === 0);
  const problems = noEffect ? ["the failure had no effect"] : [];
  const left = seen.viewers.filter((v) => v.events.some((event) => event.type === "tier"));
  if (left.length > 0) problems.push(`${left.length} of ${seen.viewers.length} left MoQ`);
  const again = seen.viewers.filter((v) => v.stalls.length > 1).length;
  if (again > 0) problems.push(`${again} of ${seen.viewers.length} stalled more than once`);
  const measured = seen.viewers.map(({ longestStallMs, stalls }) => {
    const ends = stalls.map(({ after, ms }) => after + ms);
    const recoveredMs = Math.max(0, ...ends);
    return {
      stillMs: longestStallMs,
      // The last picture is counted as still until the end.
      recoveredMs: recoveredMs >= endedAt - failedAt - 1 ? Infinity : recoveredMs,
    };
  });
  const row = (who, impact, more) => ({
    failure: name,
    fails,
    who,
    load,
    recoveredMs: impact.map((one) => one.recoveredMs),
    stillMs: impact.map((one) => one.stillMs),
    // #87's limit for every rendition: one rebuffer of less than 2 s.
    limit: { share: 1, recoveredMs: 2_000 },
    ...more,
  });
  return [
    row("players in Chromium", measured, { problems, detail: { viewers: seen.viewers } }),
    row(
      "synthetic viewers",
      alongside.map((times) => pictureImpact(times, failedAt, endedAt)),
    ),
  ];
}

/** The times at which each of `count` viewers of the ladder got a picture. */
async function watch(count, dir, { relayUrl, broadcast, until }) {
  // Twice, so that they join again when the picture ends or stands still for 2 s.
  const args = [
    "--url",
    relayUrl,
    "--url",
    relayUrl,
    "--broadcast",
    broadcast,
    "--viewers",
    `${count}`,
  ];
  const child = spawn(viewer, [...args, "--ramp-ms", "1000", "--until-ms", `${until}`], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const pictures = Array.from({ length: count }, () => []);
  const rest = [];
  for await (const line of createInterface({ input: child.stdout })) {
    const [kind, index, capture, , arrival] = line.split("\t");
    if (kind === "media") pictures[Number(index)].push({ capture, arrival: Number(arrival) });
    else rest.push(line);
  }
  writeFileSync(path.join(dir, "viewers.log"), `${rest.join("\n")}\n`);
  return pictures.map(newPictures);
}
