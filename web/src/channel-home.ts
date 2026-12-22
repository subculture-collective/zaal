// What the channel page's home tab picks from a channel's clips and recordings (#408): its highest
// voted clips, and the categories it streamed most recently. Plain functions; Channel.tsx draws.
import { categorySlug } from "./category.ts";
import type { Clip } from "./clips.ts";
import { type Recording, sortRecordings } from "./past.ts";

/** How many clips and categories the home tab shows. */
export const homeClips = 4;
export const homeCategories = 6;

/** Keep the API's vote ranking, including its tie breakers. */
export function topClips(clips: Clip[], limit = homeClips): Clip[] {
  return clips.slice(0, limit);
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

/** What a streamer may put first on the home tab (#790). */
export type FeatureType = "playlist" | "clip" | "recording";

export interface Feature {
  type: FeatureType;
  id: string;
}

/** GET and PUT /api/channels/{channel}/featured; see control/README.md. */
export interface ChannelHome {
  featured: (Feature & { item?: unknown }) | null;
  suggested: { name: string; broadcast: string; avatar_url: string }[];
}

export const featuredPath = (channel: string) =>
  `/api/channels/${encodeURIComponent(channel)}/featured`;

/** A choice as one value for a select, and back; the empty value is no choice. */
export const featureValue = (feature: Feature | null): string =>
  feature ? `${feature.type}:${feature.id}` : "";

export function parseFeature(value: string): Feature | null {
  const match = /^(playlist|clip|recording):(.+)$/.exec(value);
  return match ? { type: match[1] as FeatureType, id: match[2] } : null;
}

/** The channel names typed in one field, separated by commas or spaces, an optional leading @. */
export function parseChannelNames(typed: string): string[] {
  return typed
    .split(/[\s,]+/)
    .map((name) => name.replace(/^@/, ""))
    .filter((name) => name !== "");
}
