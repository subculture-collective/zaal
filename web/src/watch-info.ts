// What the info row under the video and the tab title say on the watch page. A live broadcast
// shows what the channel says now; a finished recording shows what it was called when it was
// streamed. No DOM and no clock of its own, so it runs under `node --test`.
import { formatViews, type Recording } from "./past.ts";

/** The title of a recording that kept none. */
export const PAST_TITLE = "Past broadcast";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Whether the recording is finished, not the growing one of a broadcast that is still live. */
export function isFinished(recording: Recording | null | undefined): recording is Recording {
  return recording != null && !recording.live;
}

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

/**
 * How long before `now` (epoch milliseconds) a recording began: "just now", "5 minutes ago",
 * "2 hours ago", "yesterday", "3 days ago", "2 months ago", "1 year ago". Undefined when the
 * recording has no start time.
 */
export function relativeAge(startedAt: string | null | undefined, now: number): string | undefined {
  const started = Date.parse(startedAt ?? "");
  if (Number.isNaN(started)) return undefined;
  const ms = now - started;
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) return plural(Math.floor(ms / MINUTE), "minute");
  if (ms < DAY) return plural(Math.floor(ms / HOUR), "hour");
  const days = Math.floor(ms / DAY);
  if (days < 2) return "yesterday";
  if (days < 30) return plural(days, "day");
  if (days < 365) return plural(Math.floor(days / 30), "month");
  return plural(Math.floor(days / 365), "year");
}

/** What the info row shows for a finished recording. */
export interface RecordingRow {
  title: string;
  /** Undefined when the recording kept none. */
  category: string | undefined;
  /** The start time as the server gave it, for the row's `dateTime`; undefined without a clock. */
  startedAt: string | undefined;
  age: string | undefined;
  /** Undefined from a server that does not count views. */
  views: string | undefined;
}

/** The recording's own title, category, age and views; never the channel's current ones. */
export function recordingRow(recording: Recording, now: number): RecordingRow {
  const started = Date.parse(recording.started_at ?? "");
  return {
    title: recording.title?.trim() || PAST_TITLE,
    category: recording.category?.trim() || undefined,
    startedAt: Number.isNaN(started) ? undefined : (recording.started_at ?? undefined),
    age: relativeAge(recording.started_at, now),
    views: recording.views === undefined ? undefined : formatViews(recording.views),
  };
}

/** "<title> · <channel> · Zaal", or "<channel> · Zaal" with no title. */
export function tabTitle(title: string | undefined, channel: string): string {
  const named = title?.trim();
  return named ? `${named} · ${channel} · Zaal` : `${channel} · Zaal`;
}

/**
 * The tab title of the watch page: a finished recording's own title, otherwise the title the
 * channel has now, which a live broadcast, a rewound one and an offline channel all use.
 */
export function watchTabTitle(
  recording: Recording | null | undefined,
  liveTitle: string | undefined,
  channel: string,
): string {
  return tabTitle(isFinished(recording) ? recording.title : liveTitle, channel);
}
