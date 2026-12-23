import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { type HlsAddress, HlsUrls, SILENT_MS } from "./hlsurl.ts";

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

const on = (cdn: string): HlsAddress => ({ url: `https://${cdn}.example/a.hang/index.m3u8`, cdn });
const partOn = (cdn: string) => `https://${cdn}.example/a.hang/source/part1.mp4`;
const settle = () => new Promise(setImmediate);

/** Addresses on `one`, and what they ask for. `next` answers. */
function leaving(t: TestContext, next: (lost?: string) => Promise<HlsAddress>) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  // The longest wait of all the viewers of a dead CDN.
  t.mock.method(Math, "random", () => 1);
  const asked: (string | undefined)[] = [];
  let restarts = 0;
  const urls = new HlsUrls(
    on("one"),
    (lost) => {
      asked.push(lost);
      return next(lost);
    },
    () => restarts++,
  );
  return { urls, asked, restarts: () => restarts, tick: (ms: number) => t.mock.timers.tick(ms) };
}

test("leaves a CDN that keeps failing, within 2 s of finding out", async (t) => {
  const { urls, asked, restarts, tick } = leaving(t, async () => on("two"));
  urls.answered();
  tick(100);
  // The playlist and a part, at once: one blip.
  urls.failed();
  urls.failed();
  tick(2_000);
  await settle();
  assert.deepEqual(asked, []);
  // hls.js tried again after a second.
  urls.failed();
  urls.failed();
  tick(1_999);
  await settle();
  assert.deepEqual(asked, []);
  tick(1);
  await settle();
  assert.deepEqual(asked, ["one"]);
  assert.equal(restarts(), 1);
  assert.equal(await urls.current(partOn("one")), partOn("two"));
});

test("stays on a CDN whose failure was a blip", async (t) => {
  const { urls, asked, tick } = leaving(t, async () => on("two"));
  for (let i = 0; i < 5; i++) {
    urls.failed();
    urls.failed();
    tick(1_000);
    urls.answered();
    tick(10_000);
  }
  await settle();
  assert.deepEqual(asked, []);
});

test("leaves a CDN that fails now and then", async (t) => {
  const { urls, asked, tick } = leaving(t, async () => on("two"));
  for (let i = 0; i < 3; i++) {
    urls.answered();
    tick(1_000);
    urls.failed();
  }
  tick(2_000);
  await settle();
  assert.deepEqual(asked, ["one"]);
});

test("leaves a CDN that says nothing, unless another request got something", async (t) => {
  const { urls, asked, tick } = leaving(t, async () => on("two"));
  const sent = Date.now();
  tick(SILENT_MS - 1);
  urls.answered();
  tick(1);
  urls.failed(sent);
  tick(5_000);
  await settle();
  assert.deepEqual(asked, []);
  urls.failed(Date.now() - SILENT_MS);
  tick(2_000);
  await settle();
  assert.deepEqual(asked, ["one"]);
});

test("asks at once at the start, and less and less often while no CDN answers", async (t) => {
  const { urls, asked, restarts, tick } = leaving(t, async (lost) =>
    on(lost === "one" ? "two" : "one"),
  );
  const fail = () => {
    urls.failed();
    tick(500);
    urls.failed();
  };
  const waits = [0, 1_000, 2_000, 4_000, 8_000, 10_000, 10_000];
  for (const [i, wait] of waits.entries()) {
    fail();
    if (wait) {
      tick(wait - 1);
      await settle();
      assert.equal(asked.length, i);
    }
    tick(1);
    await settle();
    assert.equal(asked.length, i + 1);
  }
  assert.deepEqual(asked.slice(0, 3), ["one", "two", "one"]);
  assert.equal(restarts(), waits.length);
});

test("tries the same CDN again when the session does not answer", async (t) => {
  const { urls, asked, restarts, tick } = leaving(t, async () => {
    throw new Error("offline");
  });
  urls.failed();
  tick(500);
  urls.failed();
  tick(0);
  await settle();
  assert.deepEqual(asked, ["one"]);
  assert.equal(restarts(), 1);
  assert.equal(await urls.current(partOn("one")), partOn("one"));
});

test("has nowhere to go without a CDN's name", () => {
  const urls = new HlsUrls(at("t1"), () => assert.fail("asked for another"));
  assert.equal(urls.canLeave, false);
  for (let i = 0; i < 5; i++) urls.failed(0);
});
