import assert from "node:assert/strict";
import { test } from "node:test";
import { exceeded, newPictures, pictureImpact, table } from "./impact.mjs";

/** A picture every 33 ms from 0 to `until`, but for the waits in `still`, [from, to] each. */
const pictures = (until, ...still) =>
  Array.from({ length: Math.ceil(until / 33) }, (_, i) => i * 33).filter(
    (at) => !still.some(([from, to]) => at > from && at < to),
  );

test("a viewer recovers when the last stall ends", () => {
  const one = pictureImpact(pictures(10_000, [1_000, 3_000]), 1_000, 10_000);
  assert.ok(one.recoveredMs >= 2_000 && one.recoveredMs < 2_040, `${one.recoveredMs}`);
  assert.ok(one.stillMs >= 2_000 && one.stillMs < 2_080, `${one.stillMs}`);
  const two = pictureImpact(pictures(10_000, [1_000, 3_000], [5_000, 5_700]), 1_000, 10_000);
  assert.ok(two.recoveredMs >= 4_700 && two.recoveredMs < 4_740, `${two.recoveredMs}`);
  assert.equal(two.stillMs, one.stillMs);
  const late = pictureImpact(pictures(10_000, [4_000, 5_000], [6_000, 7_000]), 1_000, 10_000);
  assert.equal(late.stalls.length, 2);
  const [first] = late.stalls;
  assert.ok(first.after > 2_960 && first.after <= 3_000, `${first.after}`);
  assert.ok(first.ms >= 1_000 && first.ms < 1_080, `${first.ms}`);
});

test("a pause too short to be a stall is not one, and one before the failure does not count", () => {
  const short = pictureImpact(pictures(10_000, [1_000, 1_300]), 1_000, 10_000);
  assert.equal(short.recoveredMs, 0);
  assert.ok(short.stillMs >= 300);
  const before = pictureImpact(pictures(10_000, [1_000, 3_000]), 5_000, 10_000);
  assert.deepEqual(before, { stillMs: 33, recoveredMs: 0, stalls: [] });
});

test("a picture that stands still at the end never recovered", () => {
  const { recoveredMs, stillMs } = pictureImpact(pictures(4_000), 4_000, 10_000);
  assert.equal(recoveredMs, Infinity);
  assert.ok(stillMs >= 6_000);
  assert.equal(pictureImpact([], 4_000, 10_000).recoveredMs, Infinity);
});

const row = {
  failure: "relay",
  fails: "an edge",
  who: "players",
  load: 3,
  limit: { share: 1, recoveredMs: 2_000 },
};

test("a run fails when one viewer is over the threshold, and says why", () => {
  const good = { ...row, recoveredMs: [900, 1_900], stillMs: [950, 1_950] };
  assert.deepEqual(exceeded(good), []);
  assert.match(table([good]), /\| pass \|$/m);
  const slow = { ...row, recoveredMs: [900, 2_100], stillMs: [950, 1_950] };
  assert.deepEqual(exceeded(slow), ["the slowest took 2.1 s to recover"]);
  assert.match(table([slow]), /\| FAIL \|$/m);
  const still = { ...row, recoveredMs: [900, 1_900], stillMs: [950, 2_100] };
  assert.deepEqual(exceeded(still), ["the slowest waited 2.1 s"]);
  const own = { ...good, limit: { ...row.limit, stillMs: 1_000 } };
  assert.deepEqual(exceeded(own), ["the slowest waited 1.9 s"]);
});

test("a share may be over a threshold for 95%, but nobody may be left out", () => {
  const most = Array(99).fill(1_000);
  const limit = { share: 0.95, recoveredMs: 2_000 };
  assert.deepEqual(exceeded({ ...row, limit, recoveredMs: [...most, 9_000], stillMs: most }), []);
  assert.deepEqual(exceeded({ ...row, limit, recoveredMs: [...most, Infinity], stillMs: most }), [
    "1 of 100 never recovered",
  ]);
});

test("lost messages, other problems and an empty run fail too", () => {
  const good = { ...row, recoveredMs: [900], stillMs: [900] };
  assert.deepEqual(exceeded({ ...good, lost: 3 }), ["3 messages lost"]);
  assert.deepEqual(exceeded({ ...good, problems: ["it had no effect"] }), ["it had no effect"]);
  assert.deepEqual(exceeded({ ...row, recoveredMs: [], stillMs: [] }), ["nobody was measured"]);
});

test("a failure that could not be measured is not a pass", () => {
  assert.match(table([{ failure: "cdn", unmeasured: true }]), /\| FAIL \|$/m);
});

test("an old picture sent again is not a new one", () => {
  const pictures = [
    { capture: 1, arrival: 11 },
    { capture: 3, arrival: 13 },
    { capture: 2, arrival: 20 },
    { capture: 3, arrival: 21 },
    { capture: 4, arrival: 30 },
  ];
  assert.deepEqual(newPictures(pictures), [11, 13, 30]);
});
