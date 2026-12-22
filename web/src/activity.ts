// The desk's activity feed: which channel events it lists, how history pages and live events
// join into one list, and what each row says. No framework here, so node:test covers it.

import { type ChannelEvent, raidSentence } from "./channel-events.ts";

export const categories = [
  { id: "follow", label: "Follows", types: ["follow"] },
  { id: "raid", label: "Raids", types: ["raid.in", "raid.out"] },
  { id: "redemption", label: "Redemptions", types: ["redemption"] },
  { id: "poll", label: "Polls", types: ["poll"] },
  { id: "clip", label: "Clips", types: ["clip"] },
  { id: "goal", label: "Goals", types: ["goal.reached"] },
  { id: "stream", label: "Stream changes", types: ["live", "offline", "title", "category"] },
] as const satisfies readonly {
  id: string;
  label: string;
  types: readonly ChannelEvent["type"][];
}[];

export type Category = (typeof categories)[number]["id"];

const feedTypes = new Set<string>(categories.flatMap((category) => category.types));

/** The page size of GET /api/channel/events. A shorter page is the end of the history. */
export const pageSize = 50;

export function historyPath(before?: number): string {
  const query = new URLSearchParams([...feedTypes].map((type) => ["type", type]));
  if (before !== undefined) query.set("before", String(before));
  return `/api/channel/events?${query}`;
}

/** History keeps values as they were published; live events arrive already worded. */
export function fromHistory(events: ChannelEvent[]): ChannelEvent[] {
  return events.map((event) =>
    event.type === "raid.in" || event.type === "raid.out"
      ? { ...event, value: raidSentence(event.type, event.value) ?? "Raid" }
      : event,
  );
}

/** Both lists by id, newest first. Events the feed does not list are left out. */
export function merge(a: ChannelEvent[], b: ChannelEvent[]): ChannelEvent[] {
  const byId = new Map<string, ChannelEvent>();
  for (const event of [...a, ...b]) {
    // A poll event without its question is a vote; the server keeps none, but sends them live.
    if (feedTypes.has(event.type) && (event.type !== "poll" || event.value)) {
      byId.set(event.id, event);
    }
  }
  return [...byId.values()].sort((x, y) => y.at - x.at);
}

export interface Feed {
  rows: ChannelEvent[];
  /** Whether older history is left; undefined until a page has loaded. */
  more?: boolean;
}

/** Takes the newest history page, loaded on open and again after a reconnect. */
export function withNewest(feed: Feed, page: ChannelEvent[]): Feed {
  const full = page.length === pageSize;
  // A full page whose oldest row we lack may leave a hole below it: drop what is older. The
  // oldest, because a live event can reach the list before the page that also holds it.
  const gap = full && !feed.rows.some((event) => event.id === page.at(-1)?.id);
  const kept = gap ? feed.rows.filter((event) => event.at > page[0].at) : feed.rows;
  return {
    rows: merge(kept, fromHistory(page)),
    more: gap || feed.more === undefined ? full : feed.more && full,
  };
}

/** Takes the page before `before`, unless the list's end has moved since it was asked for. */
export function withOlder(feed: Feed, before: number, page: ChannelEvent[]): Feed {
  if (feed.rows.at(-1)?.at !== before) return feed;
  return { rows: merge(feed.rows, fromHistory(page)), more: page.length === pageSize };
}

const day = 24 * 60 * 60 * 1000 * 1000; // in the events' microseconds

/**
 * controld announces live streams again when it restarts. A "live" that follows another with no
 * "offline" between them, within a day, is the same stream: keep the first. `rows` is newest first.
 */
export function collapseLive(rows: ChannelEvent[]): ChannelEvent[] {
  let since: number | undefined;
  return rows
    .toReversed()
    .filter((event) => {
      if (event.type === "offline") since = undefined;
      if (event.type !== "live") return true;
      if (since !== undefined && event.at - since < day) return false;
      since = event.at;
      return true;
    })
    .reverse();
}

export function visible(rows: ChannelEvent[], hidden: readonly Category[]): ChannelEvent[] {
  const types = new Set<string>(
    categories.filter(({ id }) => !hidden.includes(id)).flatMap((category) => category.types),
  );
  return collapseLive(rows).filter((event) => types.has(event.type));
}

export function wording({ type, value = "" }: ChannelEvent): string {
  switch (type) {
    case "follow":
      // A follower who hid their name from alerts is stored without it.
      return `${value || "A hidden follower"} followed`;
    case "poll":
      return `Poll started: ${value}`;
    case "clip":
      return "New clip";
    case "goal.reached":
      return `Goal of ${value} reached`;
    case "appeal":
      return `${value} appealed a chat ban`;
    case "live":
      return "Stream went live";
    case "offline":
      return "Stream ended";
    case "title":
      return value ? `Title changed to “${value}”` : "Title cleared";
    case "category":
      return value ? `Category changed to ${value}` : "Category cleared";
    default:
      // Raids and redemptions arrive as sentences.
      return value;
  }
}

/** The time today, with the date before it on any other day. `at` is in microseconds. */
export function when(at: number, now = new Date()): string {
  const date = new Date(at / 1000);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === now.toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

type Store = Pick<Storage, "getItem" | "setItem">;
const hiddenKey = (channel: string) => `zaal-activity-hidden:${channel}`;

/** The categories this account hid, kept in this browser. Storage can be missing or throw. */
export function readHidden(channel: string, storage?: Store): Category[] {
  try {
    const saved: unknown = JSON.parse(
      (storage ?? localStorage).getItem(hiddenKey(channel)) ?? "[]",
    );
    return Array.isArray(saved)
      ? categories.map(({ id }) => id).filter((id) => saved.includes(id))
      : [];
  } catch {
    return [];
  }
}

export function saveHidden(channel: string, hidden: readonly Category[], storage?: Store): void {
  try {
    (storage ?? localStorage).setItem(hiddenKey(channel), JSON.stringify(hidden));
  } catch {
    // Kept for this page only.
  }
}
