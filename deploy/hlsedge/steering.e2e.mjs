// Two CDNs, one of which fails while viewers arrive (README.md, "Two CDNs"): they are split by
// weight, and within 60 s none is sent to the one that fails. `make e2e-cdn` builds what this
// needs. steering.mjs has more ways to fail, for a run by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMIT_MS, steer } from "./steering.mjs";

for (const [name, options] of [
  ["refuses connections", { failure: "refuse", recover: true }],
  ["answers three requests in ten with 503", { failure: "errors", share: 0.3 }],
]) {
  test(`new viewers leave a CDN that ${name}`, async (t) => {
    const { log, metrics, failedAt, ...result } = await steer(options);
    t.diagnostic(JSON.stringify(result));
    try {
      // Three to one, within what chance does to 400 viewers: 5 standard deviations.
      const share = result.before.one / (result.before.one + result.before.two);
      assert.ok(Math.abs(share - 0.75) < 0.11, `${share} of the viewers went to the first CDN`);
      assert.ok(result.meanwhile.one > 0, "nobody was sent there after it failed");
      assert.ok(result.steeredMs < LIMIT_MS, `it got viewers for ${result.steeredMs} ms`);
      assert.equal(result.kept, "two", "a renewal keeps its CDN");
      assert.equal(result.lost, "two", "a player that lost its CDN gets the other one at once");
      assert.equal(result.renewed, "two", "a renewal leaves a CDN that is out");
      assert.equal(result.played, 200, "the other CDN serves the stream");
      if (options.recover) assert.ok(result.recoveredMs > LIMIT_MS, "it is back, after a while");
      const healthy = `switchtv_cdn_healthy{cdn="one"} ${options.recover ? 1 : 0}`;
      assert.ok(metrics.includes(healthy), metrics.join("\n"));
    } catch (error) {
      console.error(log().slice(-10_000));
      throw error;
    }
  });
}
