// The desk's moderation figures: the stretches of time it offers, and what the figures for one
// can honestly say. control/chat adds them up from the audit log. No framework here, so
// node:test covers it.
import type { StreamTotals } from "./stream-summary.ts";

export interface Tally {
  deleted: number;
  warns: number;
  timeouts: number;
  bans: number;
  terms: number;
  settings: number;
}

export interface Figures {
  total: Tally;
  moderators: (Tally & { id: string; name: string })[];
  /** What screening rules and raid mode did by themselves. */
  automatic: Tally;
  /** The oldest time the log still speaks for. */
  kept_from_ms: number;
  /** Set when the count stopped at its limit: it holds only what happened from this time on. */
  counted_from_ms?: number;
  /** Set when a rule change in that time did not note how many terms it added. */
  terms_uncounted?: boolean;
}

export const columns: [keyof Tally, string][] = [
  ["deleted", "Messages deleted"],
  ["warns", "Warnings"],
  ["timeouts", "Time-outs"],
  ["bans", "Bans"],
  ["terms", "Terms added"],
  ["settings", "Setting changes"],
];

export const ranges = [
  [1, "Last 24 hours"],
  [7, "Last 7 days"],
  [30, "Last 30 days"],
  [90, "Last 90 days"],
  [365, "Last 12 months"],
] as const;

/** The times a choice stands for, "days:7" or "stream:12"; the end is left out of them. */
export function span(choice: string, streams: StreamTotals[], now: number) {
  const [kind, number] = choice.split(":");
  const stream = kind === "stream" && streams.find((s) => s.id === Number(number));
  if (stream) return { from: Date.parse(stream.started_at), to: Date.parse(stream.ended_at) + 1 };
  const days = kind === "days" ? Number(number) : 7;
  return { from: now - days * 86_400_000, to: now + 1 };
}

const when = (ms: number) =>
  new Date(ms).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });

// The server's clock sets how far back the log goes, and the browser's sets the last 12 months.
const slack = 3_600_000;

/** What to say in place of the figures, when the log holds nothing from that time. */
export function gone(figures: Figures, to: number): string {
  return to <= figures.kept_from_ms
    ? `The activity log only goes back to ${when(figures.kept_from_ms)}, so there are no figures for this time.`
    : "";
}

/** What the figures leave out, one sentence for each reason. */
export function gaps(figures: Figures, from: number): string[] {
  const notes: string[] = [];
  if (figures.kept_from_ms - from > slack)
    notes.push(
      `The activity log only goes back to ${when(figures.kept_from_ms)}. Anything before that is not counted.`,
    );
  if (figures.counted_from_ms)
    notes.push(
      `These figures are partial: there was too much in the log to count at once. They start at ${when(figures.counted_from_ms)}.`,
    );
  if (figures.terms_uncounted)
    notes.push("Some earlier rule changes did not record how many terms were added.");
  return notes;
}

/** The table's rows: each person, then what happened by itself, if anything did. */
export function rows(figures: Figures) {
  const automatic = columns.some(([key]) => figures.automatic[key] > 0);
  return automatic
    ? [...figures.moderators, { ...figures.automatic, id: "", name: "Automatic" }]
    : figures.moderators;
}
