import assert from "node:assert/strict";
import { test } from "node:test";
import { hoversBar, labelLeft, secondsAtPointer, seekTime } from "./seek-label.ts";

const track = { left: 100, width: 616 };

test("the second under the pointer follows the thumb, inside its half-width at each end", () => {
  // The thumb is 16 px wide, so its centre runs from 108 to 708 on this track.
  assert.equal(secondsAtPointer(108, track, 600), 0);
  assert.equal(secondsAtPointer(708, track, 600), 600);
  assert.equal(secondsAtPointer(408, track, 600), 300);
  assert.equal(secondsAtPointer(108 + 100, track, 3600), 600);
});

test("a pointer past either end of the bar gives that end", () => {
  assert.equal(secondsAtPointer(50, track, 600), 0);
  assert.equal(secondsAtPointer(900, track, 600), 600);
});

test("without a known duration or a track there is no second", () => {
  assert.equal(secondsAtPointer(300, track, 0), undefined);
  assert.equal(secondsAtPointer(300, track, Number.NaN), undefined);
  assert.equal(secondsAtPointer(300, track, Number.POSITIVE_INFINITY), undefined);
  assert.equal(secondsAtPointer(300, { left: 0, width: 10 }, 600), 0);
});

test("the time reads like the player's other times", () => {
  assert.equal(seekTime(0), "0:00");
  assert.equal(seekTime(271), "4:31");
  assert.equal(seekTime(3727), "1:02:07");
  assert.equal(seekTime(36000), "10:00:00");
});

test("the label is centred on the pointer where there is room", () => {
  assert.equal(labelLeft(300, 60, 800), 270);
});

test("the label stays inside the player at both ends and in a narrow one", () => {
  assert.equal(labelLeft(0, 60, 800), 8);
  assert.equal(labelLeft(10, 60, 800), 8);
  assert.equal(labelLeft(800, 60, 800), 732);
  assert.equal(labelLeft(790, 60, 800), 732);
  // Wider than the player: it starts at the edge margin rather than going negative.
  assert.equal(labelLeft(40, 60, 50), 8);
});

test("only a mouse or a pen shows the label, not a finger", () => {
  assert.equal(hoversBar("mouse"), true);
  assert.equal(hoversBar("pen"), true);
  assert.equal(hoversBar("touch"), false);
  assert.equal(hoversBar(""), false);
});
