// A channel's figures over a range of days: the range and its steps, how streams add up, and
// the chart's axis. Days are the browser's own, and a stream counts on the day it started. No
// framework here, so node:test covers it.

import { type StreamTotals, streamSeconds } from "./stream-summary.ts";

/** `days` whole days from the local midnight `first`. */
export interface Range {
  first: Date;
  days: number;
}

/** The widest range the server takes. */
export const longestDays = 366;

/** A local midnight `n` days after `date`'s day, whatever the clocks did in between. */
export function addDays(date: Date, n: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

/** The range of `days` days that ends with today. */
export function lastDays(days: number, now: Date): Range {
  return { first: addDays(now, 1 - days), days };
}

/** The end of a range: the midnight after its last day. */
export function endOf(range: Range): Date {
  return addDays(range.first, range.days);
}

/** The range before or after, of the same length. */
export function shift(range: Range, direction: -1 | 1): Range {
  return { first: addDays(range.first, direction * range.days), days: range.days };
}

/** A day as a date input writes it, such as 2026-01-05. */
export function dayValue(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The range from one date input's value to another's, both days included, if it is one. */
export function customRange(from: string, to: string): Range | undefined {
  const [first, last] = [from, to].map((value) => new Date(`${value}T00:00:00`));
  // A clock change makes a day an hour short or long.
  const days = Math.round((last.getTime() - first.getTime()) / 86_400_000) + 1;
  return days >= 1 && days <= longestDays ? { first, days } : undefined;
}

export type Group = "day" | "week" | "month";

/** Few enough bars to read. */
export function defaultGroup(days: number): Group {
  return days <= 31 ? "day" : days <= 120 ? "week" : "month";
}

/** The range cut into days, weeks from Monday or calendar months; the ends may be short. */
export function buckets(range: Range, group: Group): { start: Date; end: Date }[] {
  const end = endOf(range);
  const found: { start: Date; end: Date }[] = [];
  for (let start = range.first; start < end; ) {
    const next =
      group === "month"
        ? new Date(start.getFullYear(), start.getMonth() + 1, 1)
        : addDays(start, group === "day" ? 1 : 7 - ((start.getDay() + 6) % 7));
    found.push({ start, end: next < end ? next : end });
    start = next;
  }
  return found;
}

export type Metric =
  | "average_viewers"
  | "peak_viewers"
  | "follows"
  | "time_streamed"
  | "chat_messages";

export const metrics: { key: Metric; label: string }[] = [
  { key: "average_viewers", label: "Average viewers" },
  { key: "peak_viewers", label: "Peak viewers" },
  { key: "follows", label: "Follows" },
  { key: "time_streamed", label: "Time streamed" },
  { key: "chat_messages", label: "Chat messages" },
];

/** One figure over some streams, or null when none of them knows it. */
export function total(streams: StreamTotals[], metric: Metric): number | null {
  if (metric === "average_viewers") {
    // Each stream counts for as long as it was sampled.
    let minutes = 0;
    let viewers = 0;
    for (const stream of streams) {
      if (stream.average_viewers === null) continue;
      minutes += stream.minutes;
      viewers += stream.average_viewers * stream.minutes;
    }
    return minutes > 0 ? viewers / minutes : null;
  }
  const known = streams
    .map((stream) => (metric === "time_streamed" ? streamSeconds(stream) : stream[metric]))
    .filter((value) => value !== null);
  if (known.length === 0) return null;
  return metric === "peak_viewers" ? Math.max(...known) : known.reduce((a, b) => a + b, 0);
}

/** A figure for one step of the chart: a step without a stream had no time, follows or chat. */
export function step(
  streams: StreamTotals[],
  { start, end }: { start: Date; end: Date },
  metric: Metric,
): number | null {
  const inside = streams.filter((stream) => {
    const at = Date.parse(stream.started_at);
    return at >= start.getTime() && at < end.getTime();
  });
  if (inside.length === 0)
    return metric === "average_viewers" || metric === "peak_viewers" ? null : 0;
  return total(inside, metric);
}

/**
 * Round gridlines from 0 to at least `max`, at most five steps of them. `whole` keeps counts
 * from being split.
 */
export function ticks(max: number, whole: boolean): number[] {
  const rough = (max > 0 ? max : 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  let size = power * ([1, 2, 5, 10].find((n) => n * power >= rough) ?? 10);
  if (whole) size = Math.max(1, Math.ceil(size));
  const count = Math.max(1, Math.ceil(max / size - 1e-9));
  return Array.from({ length: count + 1 }, (_, i) => Number((i * size).toPrecision(12)));
}
