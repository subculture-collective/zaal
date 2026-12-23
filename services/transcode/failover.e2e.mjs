// A transcoder that fails while a stream is being watched, with a standby
// (README.md, "Standby"): a viewer on each rendition rebuffers at most once, for
// less than 2 s, and group N is still the same second in every rendition afterwards.
// `make e2e-failover` builds what it needs.
//
// Environment: FAILOVER_PORT, and whatever transcode.sh reads. The software
// encoder is the default here, because GitHub's runners have no other.
import assert from "node:assert/strict";
import { test } from "node:test";
import { failTranscoder } from "./failover.mjs";

const encoder = process.env.TRANSCODE_ENCODER ?? "software";

for (const [name, options] of [
  // Long enough for the killed one to be back, which must not move viewers again.
  ["MoQ viewers when the transcoder is killed", { failure: "kill", seconds: 12 }],
  ["MoQ viewers when its machine vanishes", { failure: "vanish", seconds: 12 }],
  // Without the packager's part (README.md, "Standby") they stand still for 12 s here:
  // hls.js finds no other rendition to go to while the stream is this young.
  ["LL-HLS viewers when it is killed", { failure: "kill", tier: "fallback", seconds: 12 }],
]) {
  test(`${name} see one short rebuffer at most`, async (t) => {
    const { load, viewers, groups, log } = await failTranscoder({ encoder, ...options });
    t.diagnostic(`load average ${load}`);
    for (const viewer of viewers) t.diagnostic(JSON.stringify(viewer));
    try {
      assert.deepEqual(
        viewers.map((v) => v.height),
        [720, 480, 360],
      );
      for (const { height, shown, longestStallMs, stalls, events } of viewers) {
        assert.ok(longestStallMs < 2_000, `${height}p stood still for ${longestStallMs} ms`);
        assert.ok(stalls.length <= 1, `${height}p stalled ${stalls.length} times`);
        const count = (...types) => events.filter((event) => types.includes(event.type)).length;
        assert.ok(count("rebuffer") <= 1, `${height}p rebuffered ${count("rebuffer")} times`);
        assert.equal(count("tier"), 0, `${height}p changed tier`);
        assert.equal(shown, height);
        assert.equal(count("rung"), 0, `${height}p changed rung`);
        // hls.js reports a playlist that comes late, and then loads it.
        const failed = events.filter((e) => e.type === "error" && (e.fatal || !options.tier));
        assert.deepEqual(failed, [], `${height}p failed`);
      }

      // The groups from the switch itself may be missing. In software the encoder
      // also skips pictures, but never a group's first.
      const after = groups.slice(-3);
      assert.equal(after.length, 3);
      for (const { sequence, renditions } of after) {
        const [source] = renditions;
        assert.ok(source.timestamps.length, `the source has group ${sequence}`);
        for (const { height, timestamps } of renditions) {
          assert.equal(timestamps[0], source.timestamps[0], `${height}p group ${sequence}`);
        }
      }
      // Without a missing rung group or a pause, no transcoder was replaced.
      const missing = groups.some(({ renditions }) => renditions.some((r) => !r.timestamps.length));
      assert.ok(missing || viewers.some((v) => v.stalls.length), "the failure had no effect");
    } catch (error) {
      console.error(log().slice(-10_000));
      throw error;
    }
  });
}
