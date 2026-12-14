// The time shown under the pointer on the seek bar. The maths is here, apart from React, so a
// test can check it: which second the pointer is over, how it reads, and where the label sits
// so that it never leaves the player.
import { formatDuration } from "./past.ts";

/**
 * How wide the browsers draw a range input's thumb. The thumb's centre travels from half this
 * from the input's left edge to half this from its right edge, so the pointer's place on the
 * track is measured inside that.
 */
export const THUMB_PX = 16;

/** The least space between the label and the player's edge. */
export const LABEL_EDGE_PX = 8;

/** A mouse or a pen hovers over the bar; a finger does not. */
export function hoversBar(pointerType: string): boolean {
  return pointerType === "mouse" || pointerType === "pen";
}

/**
 * The second of a `duration` seconds long recording under a pointer at `clientX`, over a range
 * input spanning `track`; undefined while the duration is not known. A pointer past either end
 * gives that end.
 */
export function secondsAtPointer(
  clientX: number,
  track: { left: number; width: number },
  duration: number,
  thumb = THUMB_PX,
): number | undefined {
  if (!Number.isFinite(duration) || duration <= 0) return undefined;
  const span = track.width - thumb;
  if (span <= 0) return 0;
  const fraction = (clientX - track.left - thumb / 2) / span;
  return Math.min(1, Math.max(0, fraction)) * duration;
}

/** The position written like the other times in the player: 4:31 or 1:02:07. */
export function seekTime(seconds: number): string {
  return formatDuration(seconds * 1000);
}

/**
 * The label's left edge, in pixels from the player's left edge: centred on the pointer, moved
 * in so that it stays `edge` pixels inside a player `frameWidth` wide.
 */
export function labelLeft(
  pointerX: number,
  labelWidth: number,
  frameWidth: number,
  edge = LABEL_EDGE_PX,
): number {
  const left = pointerX - labelWidth / 2;
  return Math.max(edge, Math.min(left, frameWidth - labelWidth - edge));
}
