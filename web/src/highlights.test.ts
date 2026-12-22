import assert from "node:assert/strict";
import { test } from "node:test";
import { type Highlight, highlightPage, parseTime, rangeProblem } from "./highlights.ts";

const highlight: Highlight = {
  id: "h",
  broadcast: "alice.hang",
  recording: "20260110T180000Z",
  title: "The boss",
  start_ms: 65_400,
  end_ms: 125_200,
  created_at: "2026-01-11T10:00:00Z",
};

test("a highlight plays on its recording's page from its start to its end", () => {
  assert.equal(highlightPage(highlight), "/watch/alice/recordings/20260110T180000Z?t=65&end=126");
  // From the very start there is no t to write.
  assert.equal(
    highlightPage({ ...highlight, start_ms: 0, end_ms: 5000 }),
    "/watch/alice/recordings/20260110T180000Z?end=5",
  );
});

test("times are read as seconds, minutes or hours", () => {
  assert.equal(parseTime("90"), 90);
  assert.equal(parseTime(" 1:30 "), 90);
  assert.equal(parseTime("1:02:03"), 3723);
  for (const bad of ["", "a", "1:60", "1:2:3:4", "-1", "1.5"]) {
    assert.equal(parseTime(bad), undefined, bad);
  }
});

test("a range is refused when it cannot be a highlight", () => {
  assert.equal(rangeProblem(0, 7200), "");
  assert.match(rangeProblem(0, 7201), /2 hours/);
  assert.match(rangeProblem(10, 10), /after the start/);
  assert.match(rangeProblem(undefined, 10), /1:30/);
});
