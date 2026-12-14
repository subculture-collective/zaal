// What the channel page's home tab picks from a channel's clips and recordings (#408): its most
// viewed clips, and the categories it streamed most recently. Plain functions; Channel.tsx draws.
import { categorySlug } from "./category.ts";
import type { Clip } from "./clips.ts";
import { type Recording, sortRecordings } from "./past.ts";

/** How many clips and categories the home tab shows. */
export const homeClips = 4;
export const homeCategories = 6;

/** The most viewed clips, the newest first among equals; at most `limit`. */
export function topClips(clips: Clip[], limit = homeClips): Clip[] {
  const time = (clip: Clip) => Date.parse(clip.created_at) || 0;
  return [...clips]
    .sort(
      (a, b) => (b.views ?? 0) - (a.views ?? 0) || time(b) - time(a) || a.id.localeCompare(b.id),
    )
    .slice(0, limit);
}

/**
 * The categories of the recordings, each once, the one streamed most recently first; at most
 * `limit`. A recording with no category is skipped, and "Just Chatting" and "just-chatting" are
 * one category, named as its newest recording named it.
 */
export function recentCategories(recordings: Recording[], limit = homeCategories): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const { category } of sortRecordings(recordings, "recent")) {
    const name = category?.trim();
    if (!name) continue;
    const slug = categorySlug(name);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    names.push(name);
  }
  return names.slice(0, limit);
}
