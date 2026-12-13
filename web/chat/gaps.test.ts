import assert from "node:assert/strict";
import { test } from "node:test";
import { HISTORY_SIZE, missedSome } from "./gaps.ts";

test("a full history that starts after the last message seen missed some", () => {
  assert.equal(missedSome(1000, 2000, HISTORY_SIZE), true);
  assert.equal(missedSome(1000, 2000, HISTORY_SIZE + 3), true);
});

test("history that reaches back to the last message seen missed none", () => {
  assert.equal(missedSome(1000, 1000, HISTORY_SIZE), false);
  assert.equal(missedSome(1000, 900, HISTORY_SIZE), false);
});

test("history that is not full holds everything since", () => {
  assert.equal(missedSome(1000, 2000, HISTORY_SIZE - 1), false);
});

test("a first join, or an empty history, has no gap", () => {
  assert.equal(missedSome(0, 2000, HISTORY_SIZE), false);
  assert.equal(missedSome(1000, undefined, HISTORY_SIZE), false);
});
