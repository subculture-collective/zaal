import assert from "node:assert/strict";
import test from "node:test";
import type { StreamTotals } from "./stream-summary.ts";
import {
  buckets,
  customRange,
  dayValue,
  defaultGroup,
  lastDays,
  shift,
  step,
  ticks,
  total,
} from "./trends.ts";

const stream = (day: number, over: Partial<StreamTotals> = {}): StreamTotals => ({
  id: day,
  started_at: new Date(2026, 0, day, 18).toISOString(),
  ended_at: new Date(2026, 0, day, 19).toISOString(),
  title: "",
  category: "",
  recording: "",
  minutes: 60,
  average_viewers: 4,
  peak_viewers: 8,
  chat_messages: 10,
  follows: 1,
  clips: 0,
  counting: false,
  ...over,
});

const span = ({ first, days }: { first: Date; days: number }) => `${dayValue(first)} ${days}`;

test("ranges end today and step by their length", () => {
  const range = lastDays(7, new Date(2026, 0, 15, 23, 30));
  assert.equal(span(range), "2026-01-09 7");
  assert.equal(span(shift(range, -1)), "2026-01-02 7");
  assert.equal(span(shift(range, 1)), "2026-01-16 7");
});

test("a custom range includes both days, up to a year", () => {
  assert.equal(span(customRange("2026-03-28", "2026-03-30") ?? assert.fail()), "2026-03-28 3");
  assert.equal(customRange("2026-03-28", "2026-03-27"), undefined);
  assert.equal(customRange("2024-01-01", "2026-01-01"), undefined);
  assert.equal(customRange("", "2026-01-01"), undefined);
});

test("a range is cut into days, weeks and months", () => {
  // Thursday 29 January to Tuesday 10 February 2026.
  const range = customRange("2026-01-29", "2026-02-10") ?? assert.fail();
  const starts = (group: "day" | "week" | "month") =>
    buckets(range, group).map(({ start }) => dayValue(start));
  assert.equal(starts("day").length, 13);
  assert.deepEqual(starts("week"), ["2026-01-29", "2026-02-02", "2026-02-09"]);
  assert.deepEqual(starts("month"), ["2026-01-29", "2026-02-01"]);
  assert.equal(dayValue(buckets(range, "week")[2].end), "2026-02-11");
  assert.deepEqual([7, 30, 90, 366].map(defaultGroup), ["day", "day", "week", "month"]);
});

test("streams add up", () => {
  const streams = [
    stream(1),
    stream(2, {
      minutes: 180,
      ended_at: new Date(2026, 0, 2, 21).toISOString(),
      average_viewers: 8,
      peak_viewers: 20,
      chat_messages: null,
      follows: 2,
    }),
  ];
  // Weighted by the minutes each was sampled.
  assert.equal(total(streams, "average_viewers"), 7);
  assert.equal(total(streams, "peak_viewers"), 20);
  assert.equal(total(streams, "follows"), 3);
  assert.equal(total(streams, "chat_messages"), 10);
  assert.equal(total(streams, "time_streamed"), 4 * 3600);
  assert.equal(total([], "follows"), null);
  assert.equal(total([stream(3, { follows: null })], "follows"), null);
});

test("a step without a stream streamed nothing and knows no viewers", () => {
  const [first, second] = buckets(customRange("2026-01-01", "2026-01-02") ?? assert.fail(), "day");
  const streams = [stream(1, { chat_messages: null })];
  assert.equal(step(streams, first, "follows"), 1);
  assert.equal(step(streams, first, "chat_messages"), null);
  assert.equal(step(streams, second, "follows"), 0);
  assert.equal(step(streams, second, "time_streamed"), 0);
  assert.equal(step(streams, second, "average_viewers"), null);
});

test("gridlines are round numbers", () => {
  assert.deepEqual(ticks(37, true), [0, 10, 20, 30, 40]);
  assert.deepEqual(ticks(3, true), [0, 1, 2, 3]);
  assert.deepEqual(ticks(0, true), [0, 1]);
  assert.deepEqual(ticks(1.2, false), [0, 0.5, 1, 1.5]);
});
