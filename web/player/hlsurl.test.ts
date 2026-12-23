import assert from "node:assert/strict";
import { test } from "node:test";
import { type HlsAddress, HlsUrls } from "./hlsurl.ts";

const at = (token: string, renewAt?: number, expiresAt?: number): HlsAddress => ({
  url: `https://edge.example/${token}/a.hang/index.m3u8`,
  renewAt,
  expiresAt,
});
const part = (token: string) => `https://edge.example/${token}/a.hang/source/part1.mp4`;

test("leaves an address without an end alone", async () => {
  const urls = new HlsUrls(at("t1"), () => assert.fail("asked for another"));
  assert.equal(await urls.current(part("t1")), part("t1"));
});

test("moves to a new token without waiting for it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  let answer: (address: HlsAddress) => void = () => {};
  let asked = 0;
  const urls = new HlsUrls(at("t1", 750, 1_000), () => {
    asked++;
    return new Promise((resolve) => {
      answer = resolve;
    });
  });
  t.mock.timers.tick(749);
  assert.equal(await urls.current(part("t1")), part("t1"));
  assert.equal(asked, 0);
  t.mock.timers.tick(1);
  // Requests go on with the old token, and one renewal serves them all.
  assert.equal(await urls.current(part("t1")), part("t1"));
  assert.equal(await urls.current(part("t1")), part("t1"));
  assert.equal(asked, 1);
  answer(at("t2", 1_500, 1_750));
  await new Promise(setImmediate);
  // hls.js may still name files by the first address, or by the second once it was redirected.
  assert.equal(await urls.current(`${part("t1")}?_HLS_msn=4`), `${part("t2")}?_HLS_msn=4`);
  assert.equal(await urls.current(part("t2")), part("t2"));
  assert.equal(await urls.current("https://other.example/x.mp4"), "https://other.example/x.mp4");
});

test("waits for the new token once the old one has run out", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const urls = new HlsUrls(at("t1", 750, 1_000), async () => at("t2", 60_000, 80_000));
  t.mock.timers.tick(50_000);
  assert.equal(await urls.current(part("t1")), part("t2"));
});

test("keeps the old address when the renewal fails, and tries again later", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  let asked = 0;
  const urls = new HlsUrls(at("t1", 750, 60_000), async () => {
    asked++;
    if (asked === 1) throw new Error("the control plane is down");
    // The player hands back the old address while it still works.
    if (asked === 2) return at("t1", 750, 60_000);
    return at("t2", 90_000, 120_000);
  });
  t.mock.timers.tick(750);
  assert.equal(await urls.current(part("t1")), part("t1"));
  await new Promise(setImmediate);
  await urls.current(part("t1"));
  assert.equal(asked, 1);
  t.mock.timers.tick(1_000);
  await urls.current(part("t1"));
  await new Promise(setImmediate);
  assert.equal(asked, 2);
  assert.equal(await urls.current(part("t1")), part("t1"));
  t.mock.timers.tick(2_000);
  await urls.current(part("t1"));
  await new Promise(setImmediate);
  assert.equal(asked, 3);
  assert.equal(await urls.current(part("t1")), part("t2"));
});

test("follows a renewal to another host", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const urls = new HlsUrls(at("t1", 750, 1_000), async () => ({
    url: "https://second.example/live/t2/a.hang/index.m3u8",
  }));
  t.mock.timers.tick(1_000);
  assert.equal(
    await urls.current(part("t1")),
    "https://second.example/live/t2/a.hang/source/part1.mp4",
  );
});
