import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDIO_KBPS, DEFAULT_QUALITY, type Quality, steps } from "./quality.ts";
import { Uplink } from "./uplink.ts";

/**
 * Runs an uplink against a connection that carries `link(second)` kbit/s. The encoder makes `busy`
 * times what it is asked for. Returns the quality after each second.
 */
function run(
  uplink: Uplink,
  seconds: number,
  link: (second: number) => number,
  { busy = 1, skipped = 0 } = {},
) {
  let queued = 0;
  let most = 0;
  const kbps: number[] = [];
  for (let second = 0; second < seconds; second++) {
    const encoded = uplink.quality.kbps * busy + AUDIO_KBPS;
    const arrived = Math.min(queued + encoded, link(second));
    queued += encoded - arrived;
    most = Math.max(most, queued);
    // Late once more waits than the connection carries in a second, as relay.ts says it.
    uplink.note({ encoded, arrived, waiting: queued > link(second), skipped });
    kbps.push(uplink.quality.kbps);
  }
  return { kbps, queued, most };
}

const always = (kbps: number) => () => kbps;

test("a connection that keeps up keeps the pick", () => {
  const uplink = new Uplink(DEFAULT_QUALITY);
  const { kbps } = run(uplink, 600, always(4000));
  assert.ok(kbps.every((k) => k === 2500));
  assert.equal(uplink.reason, undefined);
});

test("a slow connection gets a quality that fits it within seconds, and catches up", () => {
  const uplink = new Uplink(DEFAULT_QUALITY);
  const { kbps, queued } = run(uplink, 50, always(1500));
  assert.ok(kbps[10] + AUDIO_KBPS < 1500, `${kbps[10]} kbps after 10 s`);
  assert.equal(uplink.reason, "connection");
  assert.equal(uplink.stuck, false);
  assert.equal(queued, 0);
});

test("one bad second changes nothing", () => {
  const uplink = new Uplink(DEFAULT_QUALITY);
  const { kbps } = run(uplink, 60, (second) => (second === 20 ? 0 : 6000));
  assert.ok(kbps.every((k) => k === 2500));
});

test("the quality comes back once the connection does, one step at a time", () => {
  const uplink = new Uplink(DEFAULT_QUALITY);
  const { kbps } = run(uplink, 600, (second) => (second < 60 ? 1200 : 8000));
  assert.ok(kbps[59] < 1200);
  assert.equal(kbps.at(-1), 2500);
  assert.equal(uplink.reason, undefined);
  for (let i = 60; i < kbps.length; i++) assert.ok(kbps[i] >= kbps[i - 1]);
});

test("tries for more get rarer on a connection that never carries it", () => {
  const uplink = new Uplink(DEFAULT_QUALITY);
  const { kbps } = run(uplink, 3600, always(1800));
  const raises = kbps.flatMap((k, i) => (i > 0 && k > kbps[i - 1] ? [i] : []));
  assert.ok(raises.length >= 2 && raises.length <= 10, `${raises.length} raises in an hour`);
  const waits = raises.slice(1).map((at, i) => at - raises[i]);
  assert.ok(waits[waits.length - 1] > 2 * waits[0]);
});

test("a connection too slow for the lowest quality is said, not hidden", () => {
  const uplink = new Uplink(DEFAULT_QUALITY);
  run(uplink, 60, always(400));
  assert.equal(uplink.quality.kbps, steps(DEFAULT_QUALITY).at(-1)?.kbps);
  assert.equal(uplink.stuck, true);
  run(uplink, 120, always(4000));
  assert.equal(uplink.stuck, false);
});

test("nothing arriving at all is a lost connection, and not a reason to lower the quality", () => {
  const uplink = new Uplink(DEFAULT_QUALITY);
  run(uplink, 20, always(4000));
  run(uplink, 9, always(0));
  assert.equal(uplink.dead, true);
  assert.equal(uplink.quality.kbps, 2500);
  uplink.reconnected();
  assert.equal(uplink.dead, false);
});

test("a busy picture that ignores the bitrate cap gets a smaller size", () => {
  // The noisy test picture of issue #756 came to about 13 Mbit/s at 720p.
  const uplink = new Uplink(DEFAULT_QUALITY);
  run(uplink, 30, always(50_000), { busy: 5 });
  assert.ok(uplink.quality.height < 720);
  assert.equal(uplink.reason, "picture");
});

test("a slow connection and a busy picture together count the real rate", () => {
  const uplink = new Uplink(DEFAULT_QUALITY);
  run(uplink, 12, always(3000), { busy: 2 });
  assert.ok(uplink.quality.kbps * 2 + AUDIO_KBPS <= 3000 * 0.8);
});

test("a computer that skips frames gets less to do", () => {
  const uplink = new Uplink({ height: 1080, fps: 60, kbps: 6000 } satisfies Quality);
  run(uplink, 60, always(50_000), { skipped: 0.5 });
  assert.ok(uplink.quality.height < 1080);
  assert.equal(uplink.reason, "computer");
  assert.equal(uplink.stuck, false);
});

test("an encoder that fails gets every lower quality before the stream gives up", () => {
  const uplink = new Uplink(DEFAULT_QUALITY);
  let tries = 0;
  while (uplink.failed()) tries++;
  assert.equal(tries, steps(DEFAULT_QUALITY).length - 1);
});
