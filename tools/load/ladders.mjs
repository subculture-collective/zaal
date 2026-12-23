// How many full ladders a machine's encoder carries: one 1080p30 stream under
// more and more names, each with its own transcoder and someone watching every rung, until
// a rung loses frames. Not for the machine that serves production: it shares the video
// engine with real streams, and even with a software encoder `moq` decodes on it. docs/scale-tests.md, #81.
//
//   node tools/load/ladders.mjs [--port 4880] [--max 16] [--seconds 10] [--encoder hardware]
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { loadavg } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { catalog, moq, subscribe } from "../../services/transcode/subscribe.mjs";
import { barcodeArgs } from "../../web/e2e/publish-barcode.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const { values } = parseArgs({
  options: {
    port: { type: "string", default: "4880" },
    max: { type: "string", default: "16" },
    seconds: { type: "string", default: "10" },
    encoder: { type: "string", default: "software" },
    bitrate: { type: "string", default: "6M" },
  },
});
const FPS = 30;
/** Fewer of a rung's frames than this is a drop; the ends of a reading cost a frame or two. */
const ENOUGH = 0.97;
const seconds = Number(values.seconds);
const relay = `http://127.0.0.1:${values.port}`;
for (const name of Object.keys(process.env)) if (name.startsWith("MOQ_")) delete process.env[name];

const children = [];
function start(command, args, { env, stdio = ["ignore", "ignore", "ignore"] } = {}) {
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio,
    detached: true,
  });
  children.push(child);
  return child;
}
const stop = () => {
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // It has gone.
    }
  }
};
process.once("SIGINT", () => {
  stop();
  process.exit(130);
});

/** A broadcast's catalog, asked for until there is one. */
async function onceThere(broadcast) {
  for (let tries = 1; ; tries++) {
    try {
      return await catalog(relay, broadcast);
    } catch (error) {
      if (tries === 40) throw error;
      await sleep(500);
    }
  }
}

/** Seconds of the video encoder's time that the transcoders here have used so far, from what
 * the graphics driver counts for each open device. */
function encoderSeconds() {
  let total = 0;
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    let used = 0;
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      if (!command.includes(relay) || !command.includes("transcode")) continue;
      for (const fd of readdirSync(`/proc/${pid}/fdinfo`)) {
        const text = readFileSync(`/proc/${pid}/fdinfo/${fd}`, "utf8");
        const nanoseconds = /^drm-engine-enc:\s*(\d+) ns/m.exec(text)?.[1];
        // Copies of one descriptor repeat the figure.
        used = Math.max(used, Number(nanoseconds ?? 0) / 1e9);
      }
    } catch {
      // It has gone.
    }
    total += used;
  }
  return total;
}

let status = 0;
try {
  start(path.join(root, ".tools/bin/moq-relay"), [path.join(root, "dev/relay.toml")], {
    env: {
      MOQ_LISTEN: `127.0.0.1:${values.port}`,
      MOQ_WEB_HTTP_LISTEN: `127.0.0.1:${values.port}`,
    },
  });
  while (!(await fetch(`${relay}/certificate.sha256`).catch(() => undefined))?.ok) await sleep(200);
  const video = {
    width: 1920,
    height: 1080,
    fps: FPS,
    bitrate: values.bitrate,
  };
  const encoder = start("ffmpeg", barcodeArgs("-", video), {
    stdio: ["ignore", "pipe", "ignore"],
  });

  let carried = 0;
  const transcoders = [];
  for (let count = 1; count <= Number(values.max); count++) {
    const name = `ladder-${count}.hang`;
    const connect = ["--connect", relay, "--broadcast", name];
    const importer = start(moq, [...connect, "import", "ts"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    importer.stdin.on("error", () => {});
    encoder.stdout.pipe(importer.stdin);
    await onceThere(name);
    transcoders.push(
      start(path.join(root, "services/transcode/transcode.sh"), [name], {
        env: { RELAY_URL: relay, TRANSCODE_ENCODER: values.encoder },
      }),
    );
    const all = [];
    for (let i = 1; i <= count; i++) {
      const ladder = `ladder-${i}.hang/transcode.hang`;
      const { video } = await onceThere(ladder);
      for (const [track, { codedHeight }] of Object.entries(video.renditions)) {
        // The rungs, and not the source beside them.
        if (codedHeight < 1080) all.push({ ladder, track, height: codedHeight });
      }
    }
    // Two seconds for every rung to start, and then the measured part.
    const read = all.map(({ ladder, track }) =>
      subscribe(relay, ladder, track, (seconds + 2) * 1000),
    );
    const from = Date.now() + 2_000;
    const used = sleep(2_000).then(async () => {
      const before = encoderSeconds();
      await sleep((seconds - 1) * 1000);
      return (encoderSeconds() - before) / (seconds - 1);
    });
    const rungs = (await Promise.all(read)).map(({ frames }, i) => {
      const arrivals = frames.map(({ at }) => at).filter((at) => at >= from);
      const gaps = arrivals.slice(1).map((at, j) => at - arrivals[j]);
      const share = arrivals.length / (seconds * FPS);
      return { ...all[i], share, longest: Math.max(0, ...gaps) };
    });
    const worst = rungs.reduce((a, b) => (b.share < a.share ? b : a));
    const longest = Math.max(...rungs.map((rung) => rung.longest));
    console.log(
      `${count} ladders, ${rungs.length} rungs: the worst rung got ${(worst.share * 100).toFixed(1)}% of its frames (${worst.height}p of ladder ${worst.ladder.split(".")[0].slice(7)}); longest gap ${Math.round(longest)} ms; encoder busy ${Math.round((await used) * 100)}% of the time; load average ${loadavg()[0].toFixed(1)}`,
    );
    if (worst.share < ENOUGH) break;
    carried = count;
  }
  console.log(
    `ladders: ${carried} carried${carried === Number(values.max) ? ", and more were not tried" : ""}`,
  );
} catch (error) {
  console.error(`ladders: ${error.message}`);
  status = 1;
} finally {
  stop();
  await Promise.race([
    Promise.all(children.map((c) => c.exitCode ?? once(c, "exit"))),
    sleep(5_000),
  ]);
}
process.exit(status);
