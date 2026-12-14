// What the top bar's search field offers while the viewer types: channels (live ones marked,
// with a viewer count) and categories from GET /api/search, each saying which it is, then a last
// row that searches for the typed text; and the viewer's recent searches, which stay in this
// browser only.

import { categoryPage } from "./category.ts";
import { channelPage } from "./channel.ts";
import { type SearchResults, searchPage } from "./search.ts";

/** Fewest characters that ask the API; a single character only answers suggestions. */
export const minTerm = 2;
/** Channels and categories suggested, before the row that searches; and recent searches kept. */
export const maxSuggestions = 5;
export const maxRecent = 5;
export const recentKey = "zaal.recent-searches";

export type SuggestionKind = "channel" | "category" | "recent" | "search";

export interface Suggestion {
  key: string;
  label: string;
  href: string;
  kind: SuggestionKind;
  /** A channel's avatar address, empty for none. */
  avatar_url?: string;
  /** Set for a channel that is live now. */
  live?: { viewers: number };
}

/** The word a suggestion shows for what it is; none for the row that searches. */
export const kindLabels: Record<Exclude<SuggestionKind, "search">, string> = {
  channel: "Channel",
  category: "Category",
  recent: "Recent",
};

/**
 * Channels, then categories, at most `maxSuggestions` in all, then a last row that searches for
 * the typed text. The row is always there, so an unmatched term can still be searched.
 */
export function suggestions(results: SearchResults, term: string): Suggestion[] {
  const channels: Suggestion[] = results.channels.map((c) => ({
    key: `channel:${c.broadcast}`,
    label: c.name,
    href: channelPage(c.broadcast),
    kind: "channel",
    avatar_url: c.avatar_url ?? "",
    ...(c.live ? { live: { viewers: c.viewers } } : {}),
  }));
  const categories: Suggestion[] = results.categories.map((c) => ({
    key: `category:${c.slug}`,
    label: c.name,
    href: categoryPage(c.slug),
    kind: "category",
  }));
  return [...channels, ...categories].slice(0, maxSuggestions).concat(searchRow(term));
}

function searchRow(term: string): Suggestion[] {
  const text = term.trim();
  if (!text) return [];
  return [{ key: "search", label: `Search for ${text}`, href: searchPage(text), kind: "search" }];
}

/** What a screen reader says for an option: "alice, Channel, live, 12 viewers". */
export function suggestionName(item: Suggestion): string {
  if (item.kind === "search") return item.label;
  const parts = [item.label, item.kind === "recent" ? "Recent search" : kindLabels[item.kind]];
  if (item.live) parts.push("live", viewerNote(item.live.viewers));
  return parts.join(", ");
}

export function viewerNote(viewers: number): string {
  return `${viewers} ${viewers === 1 ? "viewer" : "viewers"}`;
}

export function recentSuggestions(terms: string[]): Suggestion[] {
  return terms.map((term) => ({
    key: `recent:${term}`,
    label: term,
    href: searchPage(term),
    kind: "recent",
  }));
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The stored recent searches, newest first; anything unreadable is none. */
export function loadRecent(store: Store): string[] {
  try {
    const list: unknown = JSON.parse(store.getItem(recentKey) ?? "[]");
    return Array.isArray(list)
      ? list.filter((t): t is string => typeof t === "string").slice(0, maxRecent)
      : [];
  } catch {
    return [];
  }
}

/** Puts a term first, once, and returns the list. A blank term changes nothing. */
export function addRecent(store: Store, term: string): string[] {
  const clean = term.trim();
  const current = loadRecent(store);
  if (!clean) return current;
  const next = [clean, ...current.filter((t) => t.toLowerCase() !== clean.toLowerCase())].slice(
    0,
    maxRecent,
  );
  try {
    store.setItem(recentKey, JSON.stringify(next));
  } catch {
    // Storage may be full or blocked; the list then lasts only for this page.
  }
  return next;
}

export function clearRecent(store: Store): void {
  try {
    store.removeItem(recentKey);
  } catch {
    // Nothing stored that could be removed.
  }
}

/** The index after an arrow key, wrapping; -1 means no option highlighted. */
export function moveActive(active: number, count: number, key: "ArrowDown" | "ArrowUp"): number {
  if (count === 0) return -1;
  if (key === "ArrowDown") return active + 1 >= count ? 0 : active + 1;
  return active <= 0 ? count - 1 : active - 1;
}
