import assert from "node:assert/strict";
import test from "node:test";
import {
  formatLength,
  recordingStartMs,
  type StreamMinute,
  type StreamTotals,
  tiles,
  timeline,
} from "./stream-summary.ts";

const stream = (over: Partial<StreamTotals> = {}): StreamTotals => ({
  id: 2,
  started_at: "2026-01-10T18:00:00Z",
  ended_at: "2026-01-10T19:30:00Z",
  title: "",
  category: "",
  recording: "",
  minutes: 90,
  average_viewers: 4.5,
  peak_viewers: 8,
  chat_messages: 1200,
  follows: 0,
  clips: 2,
  counting: false,
  ...over,
});

test("tiles give each figure and its change from the stream before", () => {
  const previous = stream({
    ended_at: "2026-01-10T18:45:00Z",
    average_viewers: 6,
    peak_viewers: 8,
    chat_messages: 100,
    follows: null,
  });
  assert.deepEqual(tiles(stream(), previous), [
    { label: "Duration", value: "1 h 30 min", change: "Up 45 min" },
    { label: "Average viewers", value: "4.5", change: "Down 1.5" },
    { label: "Peak viewers", value: "8", change: "No change" },
    { label: "Chat messages", value: "1,200", change: "Up 1,100" },
    // Nothing to compare with.
    { label: "Follows", value: "0" },
    { label: "Clips", value: "2", change: "No change" },
  ]);
  assert.ok(tiles(stream(), null).every((tile) => tile.change === undefined));
});

test("a stream with no data says so instead of zeros", () => {
  const empty = stream({
    minutes: 0,
    average_viewers: null,
    peak_viewers: null,
    chat_messages: null,
    follows: null,
    clips: null,
  });
  assert.ok(tiles(empty, stream()).every((tile) => tile.value === "Not enough data"));
  const counting = stream({ counting: true, chat_messages: null, follows: null, clips: null });
  assert.deepEqual(
    tiles(counting, null).map((tile) => tile.value),
    ["1 h 30 min", "4.5", "8", "Still counting", "Still counting", "Still counting"],
  );
});

test("lengths read in minutes and hours", () => {
  assert.equal(formatLength(20), "Under 1 min");
  assert.equal(formatLength(59 * 60), "59 min");
  assert.equal(formatLength(3600), "1 h 00 min");
});

const minute = (at: string, chat: number, follows = 0, clips = 0): StreamMinute => ({
  at,
  viewers: 1,
  chat_messages: chat,
  follows,
  clips,
});

test("the timeline marks what happened, from the start of the recording", () => {
  const start = Date.parse("2026-01-10T18:00:30Z");
  const slots = timeline(
    [
      minute("2026-01-10T18:00:00Z", 3),
      minute("2026-01-10T18:01:00Z", 0),
      minute("2026-01-10T18:05:00Z", 2, 1, 1),
    ],
    start,
    600,
  );
  assert.deepEqual(slots, [
    { at: 0, marks: { chat_messages: { count: 3, at: 0 } } },
    {
      at: 270,
      marks: {
        chat_messages: { count: 2, at: 270 },
        follows: { count: 1, at: 270 },
        clips: { count: 1, at: 270 },
      },
    },
  ]);
});

test("a long stream shares slots between minutes", () => {
  const start = Date.parse("2026-01-10T18:00:00Z");
  // Four hours gives slots of 3 minutes.
  const slots = timeline(
    [
      minute("2026-01-10T18:00:00Z", 1),
      minute("2026-01-10T18:02:00Z", 4, 1),
      // Past the end of the recording.
      minute("2026-01-10T23:00:00Z", 1),
    ],
    start,
    4 * 3600,
  );
  assert.deepEqual(slots, [
    { at: 0, marks: { chat_messages: { count: 5, at: 0 }, follows: { count: 1, at: 120 } } },
    { at: 4 * 3600, marks: { chat_messages: { count: 1, at: 4 * 3600 } } },
  ]);
});

test("a recording's name gives its start", () => {
  assert.equal(recordingStartMs("20261205T211135.123456Z"), Date.parse("2026-12-05T21:11:35.123Z"));
  assert.equal(recordingStartMs("20261205T211135Z"), Date.parse("2026-12-05T21:11:35Z"));
  assert.equal(recordingStartMs("elsewhere"), undefined);
});
