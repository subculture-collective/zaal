import assert from "node:assert/strict";
import { test } from "node:test";
import { DELETED_KEPT, RecentIds, SEEN_KEPT } from "./ids.ts";

test("100,000 messages leave each set at its cap, still holding what history can send again", () => {
  const seen = new RecentIds(SEEN_KEPT);
  const deleted = new RecentIds(DELETED_KEPT);
  for (let n = 0; n < 100_000; n++) {
    seen.add(`m${n}`);
    if (n % 3 === 0) deleted.add(`m${n}`);
  }
  assert.equal(seen.size, SEEN_KEPT);
  assert.equal(deleted.size, DELETED_KEPT);
  // History after a reconnect repeats the latest 50 messages and up to 500 deletions.
  for (let n = 100_000 - 50; n < 100_000; n++) assert.ok(seen.has(`m${n}`));
  for (let n = 99_999; n > 100_000 - 3 * 500; n -= 3) assert.ok(deleted.has(`m${n}`));
  assert.ok(!seen.has("m0"));
  assert.ok(!deleted.has("m0"));
});

test("adding an id again keeps it past newer ones", () => {
  const ids = new RecentIds(3);
  ids.add("a").add("b").add("c");
  ids.add("a");
  ids.add("d");
  assert.deepEqual([...ids], ["c", "a", "d"]);
});
