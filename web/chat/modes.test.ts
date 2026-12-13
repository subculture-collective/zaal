import assert from "node:assert/strict";
import { test } from "node:test";
import { SLOW_MODES, slowChoices, slowLabel } from "./modes.ts";

test("slow mode lengths read as Twitch's menu does", () => {
  assert.deepEqual(SLOW_MODES.map(slowLabel), [
    "Off",
    "5 s",
    "10 s",
    "30 s",
    "1 min",
    "2 min",
    "5 min",
  ]);
  assert.equal(slowLabel(90), "90 s");
});

test("a length set elsewhere is listed in its place", () => {
  assert.equal(slowChoices(30), SLOW_MODES);
  assert.deepEqual(slowChoices(45), [0, 5, 10, 30, 45, 60, 120, 300]);
});
