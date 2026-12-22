// The figures of one past broadcast as the desk words them, and where its chat messages,
// follows and clips fall on a timeline of its recording. control/history answers with the
// totals; see control/README.md. No framework here, so node:test covers it.

export interface StreamTotals {
  id: number;
  started_at: string;
  ended_at: string;
  title: string;
  category: string;
  /** Empty when the broadcast was not recorded. */
  recording: string;
  /** How many minutes were sampled. */
  minutes: number;
  average_viewers: number | null;
  peak_viewers: number | null;
  chat_messages: number | null;
  follows: number | null;
  clips: number | null;
  /** Set while the chat messages, follows and clips are still being counted. */
  counting: boolean;
}

export interface StreamMinute {
  at: string;
  viewers: number;
  chat_messages: number | null;
  follows: number | null;
  clips: number | null;
}

export const noData = "Not enough data";

/** "45 min" or "2 h 05 min". */
export function formatLength(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "Under 1 min";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** How long a broadcast ran in seconds, or null if it was seen only once. */
export function streamSeconds(stream: StreamTotals): number | null {
  const seconds = (Date.parse(stream.ended_at) - Date.parse(stream.started_at)) / 1000;
  return stream.minutes > 0 && seconds > 0 ? seconds : null;
}

const count = (value: number) => value.toLocaleString("en");
const tenth = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 1 });

interface Figure {
  label: string;
  of: (stream: StreamTotals) => number | null;
  format: (value: number) => string;
  /** Counted a few minutes after the minute it happened in. */
  late?: boolean;
  /** Changes smaller than this read as none. */
  step: number;
}

const figures: Figure[] = [
  { label: "Duration", of: streamSeconds, format: formatLength, step: 60 },
  { label: "Average viewers", of: (s) => s.average_viewers, format: tenth, step: 0.1 },
  { label: "Peak viewers", of: (s) => s.peak_viewers, format: count, step: 1 },
  { label: "Chat messages", of: (s) => s.chat_messages, format: count, late: true, step: 1 },
  { label: "Follows", of: (s) => s.follows, format: count, late: true, step: 1 },
  { label: "Clips", of: (s) => s.clips, format: count, late: true, step: 1 },
];

export interface Tile {
  label: string;
  value: string;
  /** Against the stream before; absent when either figure is unknown. */
  change?: string;
}

export function tiles(stream: StreamTotals, previous: StreamTotals | null): Tile[] {
  return figures.map(({ label, of, format, late, step }) => {
    const value = of(stream);
    if (value === null)
      return { label, value: late && stream.counting ? "Still counting" : noData };
    const before = previous && of(previous);
    if (before === null) return { label, value: format(value) };
    const difference = value - before;
    const change =
      Math.round(Math.abs(difference) / step) === 0
        ? "No change"
        : `${difference > 0 ? "Up" : "Down"} ${format(Math.abs(difference))}`;
    return { label, value: format(value), change };
  });
}

export const kinds = [
  { key: "chat_messages", label: "Chat messages", one: "chat message", many: "chat messages" },
  { key: "follows", label: "Follows", one: "follow", many: "follows" },
  { key: "clips", label: "Clips", one: "clip", many: "clips" },
] as const;

export type Kind = (typeof kinds)[number]["key"];

/** A span of the timeline in which something happened. */
export interface Slot {
  /** Seconds from the start of the timeline to the span's first mark of any kind. */
  at: number;
  marks: Partial<Record<Kind, { count: number; at: number }>>;
}

// More marks than this crowd each other on a desk card.
const maxSlots = 96;

/**
 * Where things happened in a timeline that starts at `start` (ms) and lasts `seconds`. A long
 * stream puts several minutes in one slot, so that it still reads; each mark keeps the time of
 * the first minute in its slot that has one.
 */
export function timeline(minutes: StreamMinute[], start: number, seconds: number): Slot[] {
  const size = 60 * Math.max(1, Math.ceil(seconds / 60 / maxSlots));
  const slots = new Map<number, Slot>();
  for (const minute of minutes) {
    // The first minute starts before the stream does.
    const at = Math.min(Math.max((Date.parse(minute.at) - start) / 1000, 0), Math.max(seconds, 0));
    for (const { key } of kinds) {
      const n = minute[key];
      if (!n) continue;
      const index = Math.floor(at / size);
      const slot = slots.get(index) ?? { at, marks: {} };
      slots.set(index, slot);
      const mark = slot.marks[key] ?? { count: 0, at };
      mark.count += n;
      slot.marks[key] = mark;
    }
  }
  return [...slots.entries()].sort(([a], [b]) => a - b).map(([, slot]) => slot);
}

/** When the recorder's recording begins, from its name, such as 20261205T211135.123456Z. */
export function recordingStartMs(recording: string): number | undefined {
  const parts = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\.\d+)?Z$/.exec(recording);
  if (!parts) return undefined;
  const [, year, month, day, hour, minute, second, fraction = ""] = parts;
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}${fraction.slice(0, 4)}Z`);
}
