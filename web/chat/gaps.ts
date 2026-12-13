// Whether a reconnect missed messages. History after a reconnect is the channel's latest
// messages; when more than that arrived while the viewer was away, the log marks the gap. No DOM,
// so it runs under `node --test`.

/** How many messages history gives at most: HistorySize in control/chat. */
export const HISTORY_SIZE = 50;

/** The text of the line that marks a gap. */
export const GAP_TEXT = "Some messages were missed";

/**
 * Whether history read after a reconnect leaves out messages sent while the viewer was away.
 * `lastSeenMs` is when the newest message the viewer saw before the drop was received (0 when
 * they saw none), `oldestMs` the oldest message in history, and `listed` how many messages and
 * deletions history listed. It missed some when it does not reach back to what the viewer saw
 * and is full, so older ones exist.
 */
export function missedSome(
  lastSeenMs: number,
  oldestMs: number | undefined,
  listed: number,
): boolean {
  return (
    lastSeenMs > 0 && oldestMs !== undefined && oldestMs > lastSeenMs && listed >= HISTORY_SIZE
  );
}
