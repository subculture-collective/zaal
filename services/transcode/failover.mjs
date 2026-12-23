// Kills the transcoder that is serving a stream while players watch every
// rendition of it, and measures what each viewer sees. failover.e2e.mjs asserts
// on it. By hand, for a measurement in one line of JSON per viewer and failure:
//
//   node services/transcode/failover.mjs [--standby 0|1]
//     [--failure kill|vanish|hang] [--tier live|fallback] [--source 720|1080]
//     [--encoder auto|software] [--seconds 20] [--rounds 1] [--offset 0]
//
// Needs what scripts/install-moq.sh builds, `npm ci` and Playwright's Chromium in
// web/, and for `--tier fallback` MediaMTX and the packager (`make e2e` gets them).
//
// Environment: FAILOVER_PORT, the first of six ports in a row (default 4640): the
// relay, the web app, the packager, MediaMTX's HLS and SRT, and the proxy that a
// vanishing transcoder reaches the relay through.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import dgram from "node:dgram";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { loadavg } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { catalog, groupTimestamps, moq, newestGroup } from "./subscribe.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const stream = "failover.hang";
const derivative = `${stream}/transcode.hang`;
// The player calls a picture that has not moved for this long stalled (web/player/moq.ts).
const STALL_MS = 500;

/** What `failures` returns for the first failure. */
export async function failTranscoder(options) {
  for await (const result of failures(options)) return result;
}

/**
 * Runs a stack of its own, fails the active transcoder once every viewer is
 * playing its rendition, and yields what each viewer saw from that moment and
 * the groups each rendition carried after it. Then again with new viewers, for
 * `rounds` failures.
 *
 * - `standby`: transcode.sh's TRANSCODE_STANDBY. 1 runs a second transcode.sh.
 * - `failure`: `kill` is SIGKILL. `vanish` drops every packet to and from the
 *   transcoder, as when its machine loses power. `hang` is SIGSTOP.
 * - `restart`: false takes what restarts a killed transcoder down with it.
 * - `tier`: `live` plays MoQ, `fallback` LL-HLS.
 * - `alongside`: is called once the players play, with the relay's URL, the ladder's
 *   name and when the measurement will be over, for more viewers. What it resolves to
 *   is yielded under the same name.
 * - `rounds`, `offset`: how many failures, the first `offset` ms into the wall clock's
 *   second and each other `1000 / rounds` ms further into it. Groups and segments are a
 *   second long, so together the rounds fail it at every point of them.
 */
export async function* failures({
  standby = 1,
  failure = "kill",
  restart = true,
  tier = "live",
  source = 720,
  encoder = "auto",
  seconds = 20,
  rounds = 1,
  offset = 0,
  port = Number(process.env.FAILOVER_PORT ?? 4640),
  alongside = async () => undefined,
} = {}) {
  assert.ok(rounds === 1 || failure === "kill", "only a killed transcoder comes back");
  assert.ok(rounds === 1 || restart, "without a restart nothing comes back");
  const relayUrl = `http://127.0.0.1:${port}`;
  const webUrl = `http://127.0.0.1:${port + 1}`;
  const hlsUrl = `http://127.0.0.1:${port + 2}/${stream}/index.m3u8`;
  const running = [];
  const log = [];
  const run = (command, args, env = {}, cwd = root) => {
    const child = start(command, args, env, cwd, log);
    running.push(child);
    return child;
  };
  let proxy;
  let browser;
  try {
    run(`${root}.tools/bin/moq-relay`, [`${root}dev/relay.toml`], {
      MOQ_LISTEN: `127.0.0.1:${port}`,
      MOQ_WEB_HTTP_LISTEN: `127.0.0.1:${port}`,
    });
    await until(() => answers(`${relayUrl}/certificate.sha256`), "moq-relay", log);
    const vite = ["--host", "127.0.0.1", "--port", String(port + 1), "--strictPort"];
    run("node_modules/.bin/vite", vite, {}, `${root}web`);
    await until(() => answers(`${webUrl}/e2e/blank.html`), "the web app", log);

    // The first transcoder is the one that fails, so it alone goes through the proxy.
    let transcoderUrl = relayUrl;
    if (failure === "vanish") {
      proxy = await relayProxy(port + 5, port);
      transcoderUrl = `http://127.0.0.1:${port + 5}`;
    }
    const settings = {
      TRANSCODE_ENCODER: encoder,
      // Decoding opens the GPU as well.
      TRANSCODE_DECODER: encoder === "software" ? "software" : "auto",
      TRANSCODE_STANDBY: String(standby),
    };
    const transcoders = [
      run(`${root}services/transcode/transcode.sh`, [stream], {
        ...settings,
        RELAY_URL: transcoderUrl,
      }),
    ];
    if (standby) {
      // The one that starts first serves.
      await sleep(1_000);
      transcoders.push(
        run(`${root}services/transcode/transcode.sh`, [stream], {
          ...settings,
          RELAY_URL: relayUrl,
        }),
      );
    }
    publish(run, relayUrl, source);
    const renditions = await ladder(
      relayUrl,
      [1080, 720, 480, 360].filter((h) => h <= source),
    );

    if (tier === "fallback") {
      run(`${root}services/packager/packager.sh`, [stream], {
        RELAY_URL: relayUrl,
        HLS_LISTEN: `127.0.0.1:${port + 2}`,
        MEDIAMTX_HLS_PORT: String(port + 3),
        MEDIAMTX_SRT_PORT: String(port + 4),
      });
    }

    const { chromium } = createRequire(`${root}web/package.json`)("@playwright/test");
    browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on("pageerror", (error) => log.push(`[page] ${error.message}\n`));
    page.on("response", (response) => {
      if (response.status() < 400) return;
      log.push(`${new Date().toISOString()} [page] ${response.status()} ${response.url()}\n`);
    });
    const heights = renditions.map((r) => r.height);
    const mount = () =>
      page.evaluate(mountViewers, {
        module: "/player/index.ts",
        heights,
        options: { relayUrl, broadcast: derivative, muted: true },
        hlsUrl: tier === "fallback" ? hlsUrl : undefined,
      });
    // Players read this playlist once, and it does not wait for slow rungs for ever.
    const listed = async () => {
      const playlist = await fetch(hlsUrl).then((response) => response.text());
      return playlist.split("#EXT-X-STREAM-INF").length > heights.length;
    };
    for (let round = 0; round < rounds; round++) {
      if (tier === "fallback") {
        const whole = () => listed().catch(() => false);
        await until(whole, "the LL-HLS playlist of every rendition", log, 90_000);
      }
      await page.goto(`${webUrl}/e2e/blank.html`);
      // Vite reloads the page when it first has to bundle the player's imports.
      await mount().catch(async () => {
        await page.waitForLoadState();
        await mount();
      });
      await page
        .waitForFunction(() => window.viewers.every((v) => v.settled()), undefined, {
          timeout: 60_000,
        })
        .catch(async (error) => {
          const state = await page.evaluate(() => window.viewers.map((v) => v.report()));
          throw new Error(`${error.message}\n${JSON.stringify(state)}\n${tail(log)}`);
        });
      const others = alongside({
        relayUrl,
        broadcast: derivative,
        // The waits below, one to find the transcoder and one for the point in the second, and
        // some to spare on a busy machine.
        until: Date.now() + (5 + 1 + 1 + seconds + 4) * 1_000,
      });
      // It may fail long before it is awaited below.
      others.catch(() => {});
      // Past the players' start, which moves the latency about.
      await sleep(5_000);

      const active = await busiest(transcoders);
      if (proxy) {
        const [first] = transcoders;
        assert.ok(descendants(first.pid).includes(active), "the proxied transcoder is not serving");
      }
      const load = loadavg()[0];
      const into = offset + (round * 1_000) / rounds;
      await sleep((into - (Date.now() % 1_000) + 1_000) % 1_000);
      const failedAt = Date.now();
      if (failure === "kill") {
        for (const pid of restart ? [active] : wholeScript(transcoders, active)) {
          process.kill(pid, "SIGKILL");
        }
      } else if (failure === "hang") process.kill(active, "SIGSTOP");
      else proxy.block();

      // While every rung is still watched: group N must be the same second in each.
      await sleep(6_000);
      const groups = await groupsSince(relayUrl, renditions, failedAt);
      await sleep(Math.max(0, failedAt + seconds * 1_000 - Date.now()));
      const viewers = await page.evaluate(
        (from) => window.viewers.map((v) => v.report(from)),
        failedAt,
      );
      const endedAt = Date.now();
      if (failure === "hang") process.kill(active, "SIGCONT");
      yield {
        load,
        failedAt,
        endedAt,
        alongside: await others,
        groups,
        viewers: viewers.map(({ times, ...viewer }) => ({
          ...viewer,
          ...stalls([...times, endedAt], failedAt),
        })),
        log: () => log.join(""),
      };
    }
  } catch (error) {
    error.message += `\n${tail(log)}`;
    throw error;
  } finally {
    await browser?.close();
    // The relay last: it waits for its sessions to end.
    const [relay, ...rest] = running;
    await Promise.all(rest.map(stop));
    if (relay) await stop(relay);
    proxy?.close();
  }
}

/**
 * How long the picture stood still at a time, from the failure on, and the times
 * that a player counts as a rebuffer. The last time is when the measurement
 * ended, so a picture that never moved again counts until then.
 */
function stalls(times, failedAt) {
  const gaps = times
    .slice(1)
    .map((at, i) => ({ after: Math.round(times[i] - failedAt), ms: Math.round(at - times[i]) }))
    .filter((gap) => gap.after + gap.ms > 0)
    .sort((a, b) => b.ms - a.ms);
  return {
    longestStallMs: gaps[0].ms,
    stalls: gaps.filter((gap) => gap.ms > STALL_MS),
  };
}

/** Runs in the page: a player pinned to each rendition, and when its picture moved. */
async function mountViewers({ module, heights, options, hlsUrl }) {
  // The tier that needs WebTransport is not available, so the player starts on LL-HLS.
  if (hlsUrl) delete window.WebTransport;
  const { createPlayer } = await import(module);
  document.body.replaceChildren();
  document.body.style.cssText = "margin:0;display:grid;grid-template-columns:640px 640px";
  window.viewers = heights.map((height) => {
    const container = document.createElement("div");
    container.style.width = "640px";
    document.body.append(container);
    const player = createPlayer(container, { ...options, hlsUrl });
    const events = [];
    const note = (type) => (value) => events.push({ at: Date.now(), type, ...value });
    for (const type of ["tier", "rebuffer", "error"]) player.on(type, note(type));
    player.on("rung", (rung) => note("rung")({ height: rung.height }));
    let latency;
    player.on("latency", (value) => {
      latency = value.ms;
    });
    // hls.js takes a level only once it plays, and drops it when a segment is missing
    // at the start. So ask again until it shows, and then leave the player alone.
    let pinned = false;
    let asked = -Infinity;
    const pin = () => {
      const rung = player.rungs.find((r) => r.height === height);
      if (pinned || !player.playing || !rung || performance.now() - asked < 2_000) return;
      pinned = player.rung?.height === height && asked > 0;
      asked = performance.now();
      if (!pinned) player.setRung(rung);
    };
    // When each new picture was seen, in wall-clock time. A video element's time also
    // moves while hls.js nudges it over a hole, so there a picture is a frame it drew
    // that is newer than any before.
    const times = [];
    const seen = () => times.push(performance.timeOrigin + performance.now());
    let last;
    let video;
    const frame = (_, { mediaTime }) => {
      if (!(mediaTime <= last)) {
        last = mediaTime;
        seen();
      }
      video.requestVideoFrameCallback(frame);
    };
    const watch = () => {
      pin();
      if (hlsUrl && !video) {
        video = container.querySelector("video") ?? undefined;
        video?.requestVideoFrameCallback(frame);
      } else if (!hlsUrl) {
        const shown = player.wallClock?.getTime();
        if (shown !== undefined && shown !== last) {
          last = shown;
          seen();
        }
      }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
    return {
      settled: () => pinned && player.playing && times.length > 60,
      report: (from = 0) => ({
        height,
        shown: player.rung?.height,
        latency,
        // One picture from before, so that the first gap has its start.
        times: times.slice(Math.max(0, times.findIndex((at) => at >= from) - 1)),
        events: events
          .filter((event) => event.at >= from)
          .map(({ at, ...event }) => ({ after: at - from, ...event })),
      }),
    };
  });
}

/**
 * The groups that began after the failure and are whole by now, as each rendition
 * carries them. A rendition that has no such group gets no timestamps: the source
 * keeps its groups, but a rung has none from while nobody encoded it.
 */
async function groupsSince(relayUrl, renditions, failedAt) {
  const [source] = renditions;
  // A group's number is its start in microseconds, and the source's are 1 s long.
  const newest = await newestGroup(relayUrl, source.broadcast, source.track);
  const count = Math.floor((Date.now() - failedAt) / 1_000);
  const sequences = Array.from({ length: count }, (_, i) => newest - (count - i) * 1_000_000);
  return Promise.all(
    sequences.map(async (sequence) => ({
      sequence,
      renditions: await Promise.all(
        renditions.map(async ({ height, broadcast, track }) => ({
          height,
          timestamps: await groupTimestamps(relayUrl, broadcast, track, sequence).catch(() => []),
        })),
      ),
    })),
  );
}

/** The ladder's video renditions, tallest first, once it lists these heights. */
async function ladder(relayUrl, heights) {
  for (let i = 0; ; i++) {
    const listed = await catalog(relayUrl, derivative, 2_000).catch(() => undefined);
    const renditions = Object.entries(listed?.video?.renditions ?? {})
      .map(([track, config]) => ({
        track,
        height: config.codedHeight,
        broadcast: config.broadcast === undefined ? derivative : stream,
      }))
      .sort((a, b) => b.height - a.height);
    if (String(renditions.map((r) => r.height)) === String(heights)) return renditions;
    assert.ok(i < 60, `no ladder of ${heights}: ${JSON.stringify(listed)}`);
    await sleep(500);
  }
}

/** The `moq transcode` process under these scripts that used the most CPU in a second. */
async function busiest(scripts) {
  const pids = scripts
    .flatMap((script) => descendants(script.pid))
    .filter((pid) => readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("\0transcode\0"));
  assert.ok(pids.length, "no transcoder is running");
  // User and system time, the 14th and 15th fields; the second may hold spaces.
  const ticks = (pid) => {
    const fields = readFileSync(`/proc/${pid}/stat`, "utf8")
      .replace(/^.*\) /, "")
      .split(" ");
    return Number(fields[11]) + Number(fields[12]);
  };
  const before = pids.map(ticks);
  await sleep(1_000);
  const used = pids.map((pid, i) => ticks(pid) - before[i]);
  return pids[used.indexOf(Math.max(...used))];
}

/** The script that runs process `pid` and all it runs, parents first: nothing is started again. */
function wholeScript(scripts, pid) {
  const script = scripts.find((one) => descendants(one.pid).includes(pid));
  return [script.pid, ...descendants(script.pid)];
}

function descendants(pid) {
  const { stdout } = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" });
  const children = stdout.split("\n").filter(Boolean).map(Number);
  return children.concat(children.flatMap(descendants));
}

/** The test picture as ingest asks streamers to send it: 1 s GOPs, no B-frames. */
function publish(run, relayUrl, height) {
  const size = `${(height * 16) / 9}x${height}`;
  const command =
    "ffmpeg -nostdin -hide_banner -loglevel error -re " +
    `-f lavfi -i testsrc2=size=${size}:rate=30 -f lavfi -i sine=sample_rate=48000 ` +
    `-c:v libx264 -preset ultrafast -tune zerolatency -g 30 -keyint_min 30 -bf 0 -b:v ${height > 720 ? "6M" : "3M"} ` +
    "-c:a aac -f mpegts -pes_payload_size 0 -muxdelay 0 -pcr_period 20 - | " +
    `"${moq}" --connect ${relayUrl} --broadcast ${stream} import ts`;
  run("bash", ["-c", command]);
}

/**
 * Passes QUIC to the relay until `block`, which drops every packet both ways and
 * says nothing about it, unlike the kernel does for a killed process's socket.
 */
async function relayProxy(port, target) {
  let blocked = false;
  const udp = dgram.createSocket("udp4");
  const upstreams = new Map();
  udp.on("message", (message, from) => {
    if (blocked) return;
    let upstream = upstreams.get(from.port);
    if (!upstream) {
      upstream = dgram.createSocket("udp4");
      upstream.on("message", (reply) => {
        if (!blocked) udp.send(reply, from.port, from.address);
      });
      upstreams.set(from.port, upstream);
    }
    upstream.send(message, target, "127.0.0.1");
  });
  udp.bind(port, "127.0.0.1");
  // The development relay's certificate fingerprint, read before each connection.
  const web = http.createServer(async (request, response) => {
    const answer = await fetch(`http://127.0.0.1:${target}${request.url}`);
    response.writeHead(answer.status).end(await answer.text());
  });
  web.listen(port, "127.0.0.1");
  await Promise.all([once(udp, "listening"), once(web, "listening")]);
  return {
    block() {
      blocked = true;
      web.close();
    },
    close() {
      for (const upstream of upstreams.values()) upstream.close();
      udp.close();
      web.close();
    },
  };
}

async function answers(url) {
  return (await fetch(url).catch(() => undefined))?.ok ?? false;
}

async function until(condition, what, log, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (!(await condition())) {
    assert.ok(Date.now() < deadline, `${what} did not start\n${tail(log)}`);
    await sleep(200);
  }
}

const tail = (log) => log.join("").slice(-5_000);

/** Starts a process in its own group, so `stop` reaches everything it starts. */
function start(command, args, env, cwd, log) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const output of [child.stdout, child.stderr]) {
    output.on("data", (chunk) => log.push(`${new Date().toISOString()} ${chunk}`));
  }
  return child;
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  process.kill(-child.pid, "SIGTERM");
  await exited;
}

if (import.meta.main) {
  const text = { type: "string" };
  const { values } = parseArgs({
    options: {
      standby: text,
      failure: text,
      tier: text,
      source: text,
      encoder: text,
      seconds: text,
      rounds: text,
      offset: text,
      log: { type: "boolean" },
    },
  });
  const { log: printLog, ...options } = values;
  for (const name of ["standby", "source", "seconds", "rounds", "offset"]) {
    if (options[name]) options[name] = Number(options[name]);
  }
  let print = () => "";
  for await (const { load, failedAt, groups, viewers, log } of failures(options)) {
    print = log;
    console.log(JSON.stringify({ ...options, load, failedAt: new Date(failedAt).toISOString() }));
    for (const viewer of viewers) console.log(JSON.stringify(viewer));
    for (const { sequence, renditions } of groups) {
      const starts = renditions.map(
        (r) => `${r.height}p ${r.timestamps[0]} (${r.timestamps.length})`,
      );
      console.log(`group ${sequence} starts at ${starts.join(", ")}`);
    }
  }
  if (printLog) console.log(print());
}
