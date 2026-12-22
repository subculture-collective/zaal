import assert from "node:assert/strict";
import { test } from "node:test";
import {
  featureValue,
  homeCategories,
  homeClips,
  parseChannelNames,
  parseFeature,
  recentCategories,
  topClips,
} from "./channel-home.ts";
import type { Clip } from "./clips.ts";
import type { Recording } from "./past.ts";

const clip = (id: string, views: number, created_at = "2026-12-01T10:00:00Z"): Clip => ({
  id,
  broadcast: "alice.hang",
  recording: "r1",
  by: "Bob",
  started_at: null,
  duration_ms: 20_000,
  created_at,
  playlist: "",
  page: `/clips/${id}`,
  views,
});

const recording = (id: string, started_at: string | null, category?: string): Recording => ({
  id,
  started_at,
  duration_ms: 60_000,
  playlist: "",
  category,
});

test("topClips keeps the first four clips in feed order", () => {
  const clips = [1, 7, 3, 9, 5, 8].map((views) => clip(`c${views}`, views));
  assert.deepEqual(
    topClips(clips).map((c) => c.id),
    ["c1", "c7", "c3", "c9"],
  );
  assert.equal(homeClips, 4);
});

test("topClips keeps the server order among equal views and leaves its input alone", () => {
  const clips = [
    clip("old", 2, "2026-12-01T10:00:00Z"),
    clip("new", 2, "2026-12-03T10:00:00Z"),
    clip("none", 0),
  ];
  assert.deepEqual(
    topClips(clips, 2).map((c) => c.id),
    ["old", "new"],
  );
  assert.deepEqual(
    clips.map((c) => c.id),
    ["old", "new", "none"],
  );
});

test("topClips of nothing is nothing", () => {
  assert.deepEqual(topClips([]), []);
});

test("recentCategories lists each category once, the newest first", () => {
  const recordings = [
    recording("a", "2026-12-01T10:00:00Z", "Chess"),
    recording("b", "2026-12-03T10:00:00Z", "Just Chatting"),
    recording("c", "2026-12-02T10:00:00Z", "Chess"),
    recording("d", "2026-12-04T10:00:00Z", "Speedruns"),
  ];
  assert.deepEqual(recentCategories(recordings), ["Speedruns", "Just Chatting", "Chess"]);
});

test("recentCategories skips recordings with no category", () => {
  const recordings = [
    recording("a", "2026-12-04T10:00:00Z"),
    recording("b", "2026-12-03T10:00:00Z", ""),
    recording("c", "2026-12-02T10:00:00Z", "  "),
    recording("d", "2026-12-01T10:00:00Z", "Chess"),
  ];
  assert.deepEqual(recentCategories(recordings), ["Chess"]);
  assert.deepEqual(recentCategories([recording("a", null)]), []);
});

test("recentCategories counts spelling variants of a slug as one, named by the newest", () => {
  const recordings = [
    recording("a", "2026-12-01T10:00:00Z", "just-chatting"),
    recording("b", "2026-12-02T10:00:00Z", "Just  Chatting"),
  ];
  assert.deepEqual(recentCategories(recordings), ["Just  Chatting"]);
});

test("recentCategories stops at six", () => {
  const recordings = Array.from({ length: 9 }, (_, i) =>
    recording(`r${i}`, `2026-12-0${i + 1}T10:00:00Z`, `Game ${i}`),
  );
  const names = recentCategories(recordings);
  assert.equal(names.length, homeCategories);
  assert.equal(names[0], "Game 8");
  assert.equal(names.at(-1), "Game 3");
});

test("a featured choice survives a trip through a select value", () => {
  for (const feature of [
    { type: "playlist", id: "ABC" },
    { type: "recording", id: "20260110T180000Z" },
  ] as const)
    assert.deepEqual(parseFeature(featureValue(feature)), feature);
  assert.equal(parseFeature(""), null);
  assert.equal(parseFeature("panel:1"), null);
});

test("typed channel names lose their @ and separators", () => {
  assert.deepEqual(parseChannelNames("@bob, carol  dave,"), ["bob", "carol", "dave"]);
});
