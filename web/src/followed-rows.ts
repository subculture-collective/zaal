// Which followed channels the sidebar lists (#382): up to 10 live channels, then Show more reveals
// the next 10 rows each time, offline channels included, and Show less goes back. No React here.
import type { Followed } from "./follows.ts";

/** The most live channels the first view lists, and the rows each Show more adds. */
export const FOLLOWED_STEP = 10;

/**
 * Live channels first, the most watched first; then the offline channels by name. A name is the
 * same on every refresh, so rows do not move while the viewer reads (unlike the page that lists
 * the offline ones by when they were last live). Ties keep a fixed order by broadcast.
 */
export function followedOrder(channels: Followed[]): Followed[] {
  const byName = (a: Followed, b: Followed) =>
    a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
    a.broadcast.localeCompare(b.broadcast);
  const live = channels
    .filter((channel) => channel.live)
    .sort((a, b) => b.viewers - a.viewers || byName(a, b));
  const offline = channels.filter((channel) => !channel.live).sort(byName);
  return [...live, ...offline];
}

export interface FollowedView {
  /** The rows to list, in order. */
  rows: Followed[];
  /** How many live channels there are in all, whether or not they are listed. */
  live: number;
  /** Whether Show more has rows to reveal. */
  canMore: boolean;
  /** Whether Show less has rows to hide. */
  canLess: boolean;
}

/**
 * The view after `more` presses of Show more. The first view lists up to 10 live channels (fewer
 * when fewer are live, so offline ones wait behind Show more); each press adds 10 rows.
 */
export function followedView(channels: Followed[], more: number): FollowedView {
  const ordered = followedOrder(channels);
  const live = ordered.filter((channel) => channel.live).length;
  const first = Math.min(live, FOLLOWED_STEP);
  const shown = Math.min(ordered.length, first + Math.max(0, more) * FOLLOWED_STEP);
  return {
    rows: ordered.slice(0, shown),
    live,
    canMore: shown < ordered.length,
    canLess: shown > first,
  };
}

/** The live channels the collapsed rail keeps, as avatars: the first view's rows. */
export function railChannels(channels: Followed[]): Followed[] {
  return followedOrder(channels)
    .filter((channel) => channel.live)
    .slice(0, FOLLOWED_STEP);
}
