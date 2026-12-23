import assert from "node:assert/strict";
import { test } from "node:test";
import { askAgainAfter } from "./chat-session.ts";

test("chat asks again later each time, up to 20 seconds, and viewers do not ask together", () => {
  const range = (failures: number) => [
    askAgainAfter(failures, () => 0),
    askAgainAfter(failures, () => 1),
  ];
  assert.deepEqual(range(1), [2000, 4000]);
  assert.deepEqual(range(2), [4000, 8000]);
  assert.deepEqual(range(50), [10_000, 20_000]);
});
