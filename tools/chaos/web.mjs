// The web app's development server, which serves the player to Chromium.
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** Starts it on `port`, with its output in the file `log`; returns what stops it. */
export async function serveWeb(port, log) {
  const out = openSync(log, "a");
  const args = ["--host", "127.0.0.1", "--port", `${port}`, "--strictPort"];
  const child = spawn("node_modules/.bin/vite", args, {
    cwd: fileURLToPath(new URL("../../web/", import.meta.url)),
    detached: true,
    stdio: ["ignore", out, out],
  });
  closeSync(out);
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGTERM");
  };
  for (let i = 0; i < 150 && child.exitCode === null; i++) {
    const page = await fetch(`http://127.0.0.1:${port}/e2e/blank.html`).catch(() => undefined);
    if (page?.ok) return stop;
    await sleep(200);
  }
  stop();
  throw new Error(`the web app did not start: ${log}`);
}
