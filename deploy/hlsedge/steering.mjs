// Makes one of two CDNs fail while viewers keep arriving, and measures how long controld
// goes on sending them there. Two hlsedge processes stand in for the CDNs, in front of a
// real packager. steering.e2e.mjs asserts on it. By hand, for one failure and a line of JSON:
//
//   node deploy/hlsedge/steering.mjs [--failure refuse|hang|errors|missing]
//     [--share 0.3] [--threshold 10] [--recover] [--log]
//
// Needs Go, ffmpeg and what scripts/install-moq.sh and scripts/install-mediamtx.sh put in
// .tools (`make e2e-cdn` gets them). It touches nothing outside its own processes.
//
// Environment: STEERING_PORT, the first of eleven ports in a row (default 4650).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../..", import.meta.url));
const bin = (name) => path.join(root, ".tools/bin", name);
// The moq binaries refuse to start with an unknown MOQ_* variable in their environment.
const clean = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("MOQ_")),
);

const stream = "steering.hang";
const weights = { one: 3, two: 1 };
/** How often a new viewer arrives. */
const VIEWER_MS = 100;
/** The issue's limit for new viewers on a failing CDN, and what recovery may take. */
export const LIMIT_MS = 60_000;
const RECOVERY_MS = 150_000;
// A CDN that is out stays out for at least a minute, so this much without a viewer is the end.
const QUIET_MS = 15_000;

/**
 * Runs a stack of its own with CDN `one` at three times the weight of `two`, makes `one` fail,
 * and returns how viewers were spread before that and for how long `one` still got new ones.
 *
 * - `failure`: `refuse` kills its edge, so connections are refused. `hang` stops the process,
 *   so they are accepted and never answered. `errors` answers `share` of the requests with 503.
 *   `missing` answers 404 to all, for a stream the other CDN has.
 * - `threshold`: max_error_percent.
 * - `recover`: undoes the failure and waits until `one` gets new viewers again.
 * - `alongside`: is called once the stack serves, with where controld and the stream are and
 *   a promise of the end, for viewers who stay. What it resolves to is returned.
 */
export async function steer({
  failure = "refuse",
  share = 0.3,
  threshold = 10,
  recover = false,
  port = Number(process.env.STEERING_PORT ?? 4650),
  alongside = async () => undefined,
} = {}) {
  assert.ok(["refuse", "hang", "errors", "missing"].includes(failure), `no failure ${failure}`);
  const dir = mkdtempSync(path.join(tmpdir(), "zaal-steering-"));
  const local = (offset) => `127.0.0.1:${port + offset}`;
  const running = [];
  const log = [];
  const run = (command, args, env = {}) => {
    const child = spawn(command, args, {
      cwd: root,
      env: { ...clean, ...env },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const output of [child.stdout, child.stderr]) {
      output.on("data", (chunk) => log.push(`${new Date().toISOString()} ${chunk}`));
    }
    running.push(child);
    return child;
  };
  let faults;
  const over = Promise.withResolvers();
  let others;
  try {
    const key = (name) => {
      const file = path.join(dir, `${name}.jwk`);
      const args = ["auth", "generate", "--algorithm", "EdDSA", "--out", file];
      execFileSync(bin("moq"), args, { env: clean });
      return file;
    };
    const [hlsKey, relayKey] = [key("hls"), key("relay")];
    const edgeBin = path.join(dir, "hlsedge");
    execFileSync("go", ["build", "-o", edgeBin, "./cmd/hlsedge"], { cwd: `${root}control` });
    const publicKey = execFileSync(edgeBin, ["public-key", hlsKey], { encoding: "utf8" }).trim();

    run(bin("moq-relay"), [`${root}dev/relay.toml`], {
      MOQ_LISTEN: local(0),
      MOQ_WEB_HTTP_LISTEN: local(0),
    });
    await until(() => answers(`http://${local(0)}/certificate.sha256`), "moq-relay", log);
    run(`${root}scripts/publish-test-pattern.sh`, [`http://${local(0)}`, stream]);
    run(`${root}services/packager/packager.sh`, [`${stream}:source-only`], {
      RELAY_URL: `http://${local(0)}`,
      HLS_LISTEN: local(1),
      MEDIAMTX_HLS_PORT: String(port + 2),
      MEDIAMTX_SRT_PORT: String(port + 3),
    });
    const playlist = `http://${local(1)}/${stream}/index.m3u8`;
    await until(() => answers(playlist), "the packager's playlist", log, 180_000);

    const edge = (offset) =>
      run(edgeBin, [], {
        HLS_EDGE_LISTEN: local(offset),
        HLS_EDGE_ORIGIN: `http://${local(1)}`,
        HLS_EDGE_KEYS: publicKey,
      });
    let first = edge(4);
    edge(5);
    faults = await faultyProxy(port + 6, port + 4);
    for (const offset of [4, 5]) {
      await until(() => answers(`http://${local(offset)}/healthz`), "hlsedge", log);
    }

    // The proxy stands in front of `one` only when it is what fails.
    const proxied = failure === "errors" || failure === "missing";
    const url = (offset) => `http://${local(offset)}/{token}/{broadcast}/index.m3u8`;
    const config = path.join(dir, "delivery.json");
    writeFileSync(
      config,
      JSON.stringify({
        cdns: [
          { id: "one", vendor: "one", url: url(proxied ? 6 : 4), weight: weights.one },
          { id: "two", vendor: "own", url: url(5), weight: weights.two },
        ],
        cdn_check: { broadcast: stream, max_error_percent: threshold },
      }),
    );
    const control = `http://${local(7)}`;
    run(`${root}deploy/control/dev.sh`, [], {
      CONTROL_PORT: String(port + 7),
      CONTROL_INTERNAL_PORT: String(port + 8),
      CONTROL_DB_PORT: String(port + 9),
      CONTROL_DB_DIR: "",
      CONTROL_MAIL_DIR: path.join(dir, "mail"),
      METRICS_ADDR: local(10),
      DIRECTORY_RELAY_URL: `http://${local(0)}`,
      STILL_HLS_URL: `http://${local(1)}/{broadcast}/index.m3u8`,
      RELAY_SIGNING_KEY: relayKey,
      RELAY_URL: `http://${local(0)}`,
      HLS_SIGNING_KEY: hlsKey,
      DELIVERY_CONFIG: config,
    });
    await until(() => answers(`${control}/healthz`), "controld", log, 180_000);

    const session = async (query = "") => {
      const response = await fetch(`${control}/api/session?broadcast=${stream}${query}`);
      assert.equal(response.status, 200);
      return response.json();
    };
    /** Lets viewers arrive until `done` says so, and returns the CDN and time of each. */
    const viewers = async (done) => {
      const seen = [];
      for (let next = Date.now(); ; next += VIEWER_MS) {
        await sleep(next - Date.now());
        const at = Date.now();
        seen.push({ at, ...(await session()) });
        if (done(seen)) return seen;
      }
    };
    const count = (seen) => ({
      one: seen.filter((viewer) => viewer.cdn === "one").length,
      two: seen.filter((viewer) => viewer.cdn === "two").length,
    });

    others = alongside({ control, stream, over: over.promise });
    // It may fail long before it is awaited below.
    others.catch(() => {});
    // Longer than the 30 s an error rate is taken over: a full window hides a fault longest.
    const before = await viewers((seen) => seen.length >= 400);
    const kept = (await session("&cdn=two")).cdn;

    const load = loadavg()[0];
    const failedAt = Date.now();
    if (failure === "refuse") await stop(first, "SIGKILL");
    else if (failure === "hang") process.kill(first.pid, "SIGSTOP");
    else faults.fail(failure === "missing" ? { status: 404, share: 1 } : { status: 503, share });
    // One that says it just lost the CDN need not wait for the checks.
    const lost = (await session("&cdn=one&failed_cdn=one")).cdn;

    const lastOn = (seen) => seen.findLast((viewer) => viewer.cdn === "one")?.at ?? failedAt;
    const after = await viewers((seen) => {
      const now = Date.now();
      return now - failedAt > 2 * LIMIT_MS || now - lastOn(seen) > QUIET_MS;
    });
    const steeredAt = lastOn(after);
    const renewed = (await session("&cdn=one")).cdn;
    // Where viewers are sent instead must play. The packager's answer tells a fault there apart.
    const played = await answer(after.at(-1).hls_url);
    const origin = await answer(playlist);

    over.resolve();
    const stayed = await others;

    let recoveredMs;
    if (recover) {
      if (failure === "refuse") first = edge(4);
      else if (failure === "hang") process.kill(first.pid, "SIGCONT");
      else faults.fail(undefined);
      const from = Date.now();
      const back = await viewers(
        (seen) => seen.at(-1).cdn === "one" || Date.now() - from > RECOVERY_MS,
      );
      if (back.at(-1).cdn === "one") recoveredMs = Date.now() - from;
    }
    const metrics = await (await fetch(`http://${local(10)}/metrics`)).text();
    return {
      load,
      failedAt,
      alongside: stayed,
      before: count(before),
      steeredMs: steeredAt - failedAt,
      meanwhile: count(after.filter((viewer) => viewer.at <= steeredAt)),
      kept,
      lost,
      renewed,
      played,
      origin,
      recoveredMs,
      metrics: metrics.split("\n").filter((line) => line.startsWith("switchtv_cdn_")),
      log: () => log.join(""),
    };
  } catch (error) {
    error.message += `\n${tail(log)}`;
    throw error;
  } finally {
    over.resolve();
    await others?.catch(() => {});
    // The relay last: it waits for its sessions to end.
    const [relay, ...rest] = running;
    await Promise.all(rest.map((child) => stop(child)));
    if (relay) await stop(relay);
    faults?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Passes requests to `target` until `fail` has it answer a share of them itself. */
async function faultyProxy(port, target) {
  let fault;
  const server = http.createServer((request, response) => {
    if (fault && Math.random() < fault.share) {
      response.writeHead(fault.status).end();
      return;
    }
    const { method, url, headers } = request;
    const upstream = http.request(
      { host: "127.0.0.1", port: target, method, path: url, headers },
      (answer) => {
        response.writeHead(answer.statusCode, answer.headers);
        answer.pipe(response);
      },
    );
    upstream.on("error", () => response.writeHead(502).end());
    request.pipe(upstream);
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return {
    fail(next) {
      fault = next;
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

/** The status a URL answers with, or why it does not. */
async function answer(url) {
  try {
    const response = await fetch(url);
    await response.arrayBuffer();
    return response.status;
  } catch (error) {
    return error.cause?.code ?? error.message;
  }
}

const answers = async (url) => (await answer(url)) === 200;

async function until(condition, what, log, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (!(await condition())) {
    assert.ok(Date.now() < deadline, `${what} did not start\n${tail(log)}`);
    await sleep(200);
  }
}

const tail = (log) => log.join("").slice(-5_000);

async function stop(child, signal = "SIGTERM") {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  // Its whole group. One that hangs takes a signal only once it runs again.
  process.kill(-child.pid, signal);
  process.kill(-child.pid, "SIGCONT");
  await exited;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      failure: { type: "string" },
      share: { type: "string" },
      threshold: { type: "string" },
      recover: { type: "boolean" },
      log: { type: "boolean" },
    },
  });
  const { log: printLog, ...options } = values;
  for (const name of ["share", "threshold"]) {
    if (options[name]) options[name] = Number(options[name]);
  }
  const { log, metrics, failedAt, ...result } = await steer(options);
  if (printLog) console.log(`${log()}\n${metrics.join("\n")}`);
  console.log(JSON.stringify({ ...options, ...result }));
}
