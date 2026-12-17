import assert from "node:assert/strict";
import { test } from "node:test";
import type { Recording } from "./past.ts";
import { relativeAge } from "./relative-age.ts";
import { isFinished, PAST_TITLE, recordingRow, tabTitle, watchTabTitle } from "./watch-info.ts";

const NOW = Date.parse("2026-12-13T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const recording = (more: Partial<Recording> = {}): Recording => ({
  id: "r1",
  started_at: ago(3 * DAY),
  duration_ms: 1000,
  playlist: "/p",
  ...more,
});

test("relativeAge counts minutes, hours, days, months and years back from now", () => {
  const age = (ms: number) => relativeAge(ago(ms), NOW);
  assert.equal(age(0), "just now");
  assert.equal(age(59_000), "just now");
  assert.equal(age(MIN), "1 minute ago");
  assert.equal(age(59 * MIN), "59 minutes ago");
  assert.equal(age(HOUR), "1 hour ago");
  assert.equal(age(2 * HOUR + 40 * MIN), "2 hours ago");
  assert.equal(age(23 * HOUR + 59 * MIN), "23 hours ago");
  assert.equal(age(DAY), "yesterday");
  assert.equal(age(47 * HOUR), "yesterday");
  assert.equal(age(2 * DAY), "2 days ago");
  assert.equal(age(29 * DAY), "29 days ago");
  assert.equal(age(30 * DAY), "1 month ago");
  assert.equal(age(75 * DAY), "2 months ago");
  assert.equal(age(364 * DAY), "12 months ago");
  assert.equal(age(365 * DAY), "1 year ago");
  assert.equal(age(800 * DAY), "2 years ago");
});

test("relativeAge says just now for a start time ahead of the clock, and nothing without one", () => {
  assert.equal(relativeAge(ago(-5 * MIN), NOW), "just now");
  assert.equal(relativeAge(null, NOW), undefined);
  assert.equal(relativeAge(undefined, NOW), undefined);
  assert.equal(relativeAge("not a date", NOW), undefined);
});

test("recordingRow shows the recording's own title, category, age and views", () => {
  assert.deepEqual(
    recordingRow(recording({ title: "Night run", category: "Speedruns", views: 12 }), NOW),
    {
      title: "Night run",
      category: "Speedruns",
      startedAt: ago(3 * DAY),
      age: "3 days ago",
      views: "12 views",
    },
  );
  assert.equal(recordingRow(recording({ views: 1 }), NOW).views, "1 view");
  assert.equal(recordingRow(recording({ views: 0 }), NOW).views, "0 views");
});

test("recordingRow falls back to a plain title and no category, never to something else", () => {
  const row = recordingRow(recording({ title: "  ", category: "" }), NOW);
  assert.equal(row.title, PAST_TITLE);
  assert.equal(row.category, undefined);
  assert.equal(recordingRow(recording(), NOW).title, PAST_TITLE);
});

test("recordingRow leaves out what the server did not give", () => {
  const row = recordingRow(recording({ started_at: null }), NOW);
  assert.equal(row.age, undefined);
  assert.equal(row.startedAt, undefined);
  assert.equal(row.views, undefined);
});

test("tabTitle names the title, channel and site, or the channel and site with no title", () => {
  assert.equal(tabTitle("Night run", "alice"), "Night run · alice · Zaal");
  assert.equal(tabTitle(undefined, "alice"), "alice · Zaal");
  assert.equal(tabTitle("", "alice"), "alice · Zaal");
  assert.equal(tabTitle("  ", "alice"), "alice · Zaal");
});

test("a finished recording is titled by itself, a live or rewound broadcast by the channel", () => {
  const finished = recording({ title: "Old title" });
  assert.equal(isFinished(finished), true);
  assert.equal(watchTabTitle(finished, "Now", "alice"), "Old title · alice · Zaal");
  // No title kept: not the channel's current one.
  assert.equal(watchTabTitle(recording(), "Now", "alice"), "alice · Zaal");
  const rewound = recording({ title: "Growing", live: true });
  assert.equal(isFinished(rewound), false);
  assert.equal(watchTabTitle(rewound, "Now", "alice"), "Now · alice · Zaal");
  assert.equal(watchTabTitle(null, "Now", "alice"), "Now · alice · Zaal");
  assert.equal(watchTabTitle(null, undefined, "alice"), "alice · Zaal");
});
