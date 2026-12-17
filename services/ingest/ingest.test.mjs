// Exercise ingest.sh without building ingestd or contacting a relay.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("ingest.sh", import.meta.url));

// Keep each ephemeral port reserved while Bash probes it via /dev/tcp.
async function port(t, host = "127.0.0.2") {
  const server = createServer((socket) => socket.end()).listen(0, host);
  t.after(() => server.close());
  await once(server, "listening");
  return server.address().port;
}

async function run(t, streams, listeners, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ingest-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "calls"), "");
  const env = {
    PATH: process.env.PATH,
    MOQ_BIN: join(dir, "moq"),
    INGESTD_BIN: join(dir, "ingestd"),
    EXPECTED: String(listeners),
    ...options,
  };
  writeFileSync(env.MOQ_BIN, `#!/usr/bin/env bash
if [[ $1 == auth ]]; then
  echo "$*" >> calls
  [[ $4 != reject ]] || exit 42
  echo "token-$6"
  exit 0
fi
echo "import [$MOQ_CONNECT_TOKEN] $*" >> calls
exec sleep 15
`, { mode: 0o755 });
  // Wait for all background imports to record their calls before triggering cleanup.
  writeFileSync(env.INGESTD_BIN, `#!/usr/bin/env bash
echo "gateway $*" >> calls
while (( $(grep -c '^import ' calls) < EXPECTED )); do sleep 0.02; done
exit 1
`, { mode: 0o755 });

  if (options.SKIP_RETRIES) {
    // Exhaust the readiness loop without a ten-second delay.
    writeFileSync(join(dir, "seq"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    env.PATH = `${dir}:${env.PATH}`;
  }
  const result = await new Promise((resolve) => {
    execFile(script, streams, { cwd: dir, env, timeout: 5000 }, (error, stdout, stderr) => {
      resolve({ status: error?.code, stdout, stderr });
    });
  });
  const calls = readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean);
  return { ...result, calls: calls.sort() };
}

test("invalid input rejects the whole batch before any process starts", async (t) => {
  const result = await run(t, ["ok.hang:1:2", "bad.hang:3:x"], 0);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /got 'bad.hang:3:x'/);
  assert.deepEqual(result.calls, []);
});

test("signing failure prevents unsigned publication", async (t) => {
  const result = await run(t, ["a.hang:1:2"], 0, { RELAY_SIGNING_KEY: "reject" });
  assert.equal(result.status, 42);
  assert.deepEqual(result.calls, ["auth sign --key reject --publish a.hang --ttl 720h"]);
});

test("unsigned SRT and WHIP use default auth and stop when the gateway exits", async (t) => {
  const whip = await port(t);
  const result = await run(t, [`a.hang:4601:${whip}`], 2);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /a listener exited; stopping the rest/);
  assert.match(result.stdout, /streamid=<stream key>/);
  const prefix = "import [] --connect http://127.0.0.1:4480 --broadcast a.hang import --linger 0s";
  assert.deepEqual(result.calls, [
    `gateway -auth http://127.0.0.1:4485 -bind 127.0.0.1 -backend 127.0.0.2 a.hang:4601:${whip}`,
    `${prefix} srt --listen 127.0.0.2:4601 --latency 120ms`,
    `${prefix} webrtc --listen 127.0.0.2:${whip} --udp-bind 127.0.0.1:${whip}`,
  ]);
});

test("tokens follow each broadcast and the Stage mix stays off the public gateway", async (t) => {
  const a = await port(t);
  const b = await port(t);
  const rtmp = await port(t);
  const mix = await port(t, "127.0.0.1");
  const first = `a.hang:4601:${a}:${rtmp}`;
  const second = `b.hang:4602:${b}`;
  const result = await run(t, [first, `${second}::${mix}`], 6, {
    RELAY_SIGNING_KEY: "fixture",
    RELAY_PUBLISH_TTL: "2h",
    RELAY_URL: "http://relay.invalid",
    INGEST_AUTH: "off",
    INGEST_BIND: "127.0.0.3",
    INGEST_CORS_ORIGIN: "https://studio.invalid",
    INGEST_METRICS_ADDR: "127.0.0.1:9103",
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /streamid=any/);
  const prefix = (name) =>
    `import [token-${name}] --connect http://relay.invalid --broadcast ${name} import --linger 0s`;
  assert.deepEqual(result.calls, [
    "auth sign --key fixture --publish a.hang --ttl 2h",
    "auth sign --key fixture --publish b.hang --ttl 2h",
    "gateway -auth off -bind 127.0.0.3 -backend 127.0.0.2 -cors-origin https://studio.invalid " +
      `-metrics 127.0.0.1:9103 ${first} ${second}`,
    `${prefix("a.hang")} srt --listen 127.0.0.2:4601 --latency 120ms`,
    `${prefix("a.hang")} webrtc --listen 127.0.0.2:${a} --udp-bind 127.0.0.3:${a}`,
    `${prefix("a.hang")} rtmp --listen 127.0.0.2:${rtmp}`,
    `${prefix("b.hang")} srt --listen 127.0.0.2:4602 --latency 120ms`,
    `${prefix("b.hang")} webrtc --listen 127.0.0.2:${b} --udp-bind 127.0.0.3:${b}`,
    `${prefix("b.hang")} webrtc --listen 127.0.0.1:${mix} --udp-bind 127.0.0.1:${mix}`,
  ].sort());
});

test("the gateway stays closed when WHIP never becomes ready", async (t) => {
  const result = await run(t, ["a.hang:4601:4602"], 2, { SKIP_RETRIES: "1" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /a.hang listener on port 4602 did not start/);
  assert.ok(!result.calls.some((call) => call.startsWith("gateway ")));
});
