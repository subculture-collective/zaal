// Kills one of the chat's gateways while messages go on: the chat load test, TestLoad in
// control/chat, with CHAT_LOAD_KILL.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { loadavg } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HISTORY_SIZE } from "../../web/chat/gaps.ts";

const control = fileURLToPath(new URL("../../control", import.meta.url));
const RATE = 50;

export async function killGateway(name, { connections, slow, dir }) {
  const report = path.join(dir, "chat.json");
  const log = path.join(dir, "chat.log");
  const load = loadavg()[0];
  const test = spawn("go", ["test", "-count=1", "-run", "^TestLoad$", "-v", "./chat"], {
    cwd: control,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      CHAT_LOAD: "1",
      CHAT_LOAD_KILL: "1",
      CHAT_LOAD_GATEWAYS: "3",
      CHAT_LOAD_CONNECTIONS: `${connections}`,
      CHAT_LOAD_RATE: `${RATE}`,
      CHAT_LOAD_SECONDS: "10",
      // The web client's 2 to 4 s, or 8 to 16.
      CHAT_LOAD_MIN_DELAY_MS: slow ? "8000" : "2000",
      CHAT_LOAD_REPORT: report,
    },
  });
  const file = createWriteStream(log);
  test.stdout.pipe(file, { end: false });
  test.stderr.pipe(file, { end: false });
  const [code] = await once(test, "close");
  file.end();
  if (!existsSync(report)) throw new Error(`the chat load test did not get that far: ${log}`);
  const {
    connections: all,
    open,
    back,
    gap,
    unsent,
    streams,
    lost,
  } = JSON.parse(readFileSync(report, "utf8"));
  const problems = [];
  // Its own limits, for the time before the failure too.
  if (code !== 0) problems.push(`the chat load test failed: ${log}`);
  if (streams !== 1) problems.push(`those who stayed received ${streams} different streams`);
  const each = (histogram) =>
    Object.entries(histogram).flatMap(([ms, count]) => Array(count).fill(Number(ms)));
  const recoveredMs = [...each(back), ...Array(all - open).fill(Infinity)];
  return [
    {
      failure: name,
      fails: `one of 3 chat gateways is killed, with ${lost} of ${all} viewers`,
      who: "viewers who were on it",
      load,
      recoveredMs,
      // The gap in the chat is the time without a connection: history fills it only so far.
      stillMs: recoveredMs,
      // The web client waits 2 to 4 s so that not everybody comes back at once. Then it has
      // 2 s to connect, subscribe and read the history.
      limit: { share: 0.95, recoveredMs: 6_000 },
      lost: unsent,
      problems,
      // The last HISTORY_SIZE messages are all a returning viewer gets.
      detail: {
        historySize: HISTORY_SIZE,
        missed: each(gap).map((ms) => Math.max(0, Math.round((ms * RATE) / 1000) - 1)),
      },
    },
  ];
}
