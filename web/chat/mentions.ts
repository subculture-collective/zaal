// Mentions and replies for the viewer: the list the chat column offers, and the count and title
// for a page nobody is looking at. No DOM, so it runs under `node --test`.
import { isMention } from "./attention.ts";
import type { Reply } from "./replies.ts";

interface Line {
  id: string;
  user: string;
  text: string;
  ordinal: number;
  reply?: Reply;
  pending?: boolean;
  gap?: boolean;
  deleted?: boolean;
}

/** Whether the line is a real message that mentions the viewer or answers them. */
function isForViewer(line: Line, viewer: string | null): boolean {
  return !line.gap && !line.pending && !line.deleted && isMention(line, viewer);
}

/** The lines that mention the viewer or answer them, in the order given. */
export function mentionsOf<L extends Line>(lines: readonly L[], viewer: string | null): L[] {
  return viewer ? lines.filter((line) => isForViewer(line, viewer)) : [];
}

/**
 * The mentions among the lines that came in after `seen`, and the newest `ordinal` of any line.
 * Lines are in the order of the server's clock, and ordinals in the order they reached this
 * page, so a message that history brought in late still counts as new.
 */
export function newMentions<L extends Line>(
  lines: readonly L[],
  seen: number,
  viewer: string | null,
): { mentions: L[]; last: number } {
  const fresh = lines.filter((line) => line.ordinal > seen);
  const last = fresh.reduce((newest, line) => Math.max(newest, line.ordinal), seen);
  return { mentions: mentionsOf(fresh, viewer), last };
}

const COUNT = /^\(\d+\) /;

/** The title with a count of unread mentions in front, replacing one already there. */
export function titleWithCount(title: string, count: number): string {
  const bare = title.replace(COUNT, "");
  return count > 0 ? `(${count}) ${bare}` : bare;
}
