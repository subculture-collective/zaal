import assert from "node:assert/strict";
import { test } from "node:test";
import { videoSummary as summary } from "./summarize.mjs";

test("empty latency samples retain counters, including genuine zeroes", () => {
  const video = { n: 0, frames: 0, unreadable: 0, fps: 0 };
  assert.match(summary(video, { framesReceived: 12, framesDecoded: 0 }), /12 received, 0 decoded/);
  assert.match(summary({ ...video, frames: 3, unreadable: 3 }), /3 unreadable/);
  assert.doesNotMatch(summary(video), /0 received|0 decoded/);
});

test("older successful measurements retain the compact summary", () => {
  assert.match(summary({ n: 2, p50: 33, p95: 67, fps: 30 }), /33 \/ 67 \(30 fps\)/);
});
