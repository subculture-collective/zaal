// What a live stream card says, apart from how it looks (#383). Card in components/Directory.tsx
// renders these; the logic is here so it can be tested without a browser.

/** How many tags a card shows before it counts the rest. */
export const CARD_TAGS = 4;

/** "1 viewer", "2 viewers": the viewer count wherever one is written out. */
export function viewers(count: number): string {
  return `${count} ${count === 1 ? "viewer" : "viewers"}`;
}

export interface CardTags {
  /** The first tags, at most CARD_TAGS, in the streamer's order. */
  shown: string[];
  /** How many more the streamer set, shown as "+N"; 0 for none. */
  more: number;
}

/** The tags a card shows: at most four, blanks and repeats left out, and a count of the rest. */
export function cardTags(tags: readonly string[] | undefined): CardTags {
  const all = [...new Set((tags ?? []).map((tag) => tag.trim()).filter(Boolean))];
  return { shown: all.slice(0, CARD_TAGS), more: Math.max(0, all.length - CARD_TAGS) };
}

/** The card's title: what the streamer wrote, or a line naming the channel when they wrote none. */
export function cardTitle(title: string | undefined, name: string): string {
  // An older control plane may send no title at all.
  return (title ?? "").trim() || `${name} is live`;
}
