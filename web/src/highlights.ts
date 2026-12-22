// Highlights (#784): named stretches of a recording that its streamer kept, from controld's
// /api/highlights. One plays on its recording's page, between `t` and `end`.

import { vodPage } from "./past.ts";

export interface Highlight {
  id: string;
  broadcast: string;
  recording: string;
  title: string;
  start_ms: number;
  end_ms: number;
  created_at: string;
  poster?: string;
  /** Set on a highlight of a hidden recording; only its streamer and admins are sent one. */
  hidden?: boolean;
}

export const maxHighlightSeconds = 2 * 60 * 60;

/**
 * The channel's highlights, newest first; undefined if the server keeps no recordings. Those of
 * hidden recordings are left out unless `hidden` asks for them, as past broadcasts are.
 */
export async function channelHighlights(
  broadcast: string,
  { hidden = false }: { hidden?: boolean } = {},
): Promise<Highlight[] | undefined> {
  const response = await fetch(`/api/highlights?${new URLSearchParams({ broadcast })}`);
  if (response.status === 503 || response.status === 404) return undefined;
  if (!response.ok) throw new Error(`highlights: ${response.status}`);
  const { highlights } = (await response.json()) as { highlights: Highlight[] };
  return hidden ? highlights : highlights.filter((highlight) => !highlight.hidden);
}

export function highlightPage(highlight: Highlight): string {
  const page = vodPage(highlight.broadcast, highlight.recording, highlight.start_ms / 1000);
  const end = Math.ceil(highlight.end_ms / 1000);
  return `${page}${page.includes("?") ? "&" : "?"}end=${end}`;
}

/** Seconds from "90", "1:30" or "1:02:03"; undefined if it is none of those. */
export function parseTime(text: string): number | undefined {
  const parts = text.trim().split(":");
  if (parts.length > 3 || parts.some((part) => !/^\d+$/.test(part))) return undefined;
  if (parts.slice(1).some((part) => Number(part) > 59)) return undefined;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

/** Why a highlight from `start` to `end` seconds cannot be saved, or "". */
export function rangeProblem(start: number | undefined, end: number | undefined): string {
  if (start === undefined || end === undefined) return "Give the times as 1:30 or 1:02:03.";
  if (end <= start) return "The end must be after the start.";
  if (end - start > maxHighlightSeconds) return "A highlight is at most 2 hours.";
  return "";
}
