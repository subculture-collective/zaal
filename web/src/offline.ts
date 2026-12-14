// What the watch page shows for a channel that is not live (#409): the offline card in place of
// the player, and what it says about the channel's last broadcast. The page only renders it.
import { agoText } from "./follows.ts";
import { type Recording, sortRecordings } from "./past.ts";

/** Directory answers in a row that must leave a channel out before a live one gets the card. */
export const answersBeforeCard = 2;

/** Whether the directory lists the broadcast, or the stream a ladder such as `a.hang/b.hang` is in. */
export function isListed(
  channels: readonly { broadcast: string }[],
  broadcast: string,
  stream: string,
): boolean {
  return channels.some(
    (channel) => channel.broadcast === broadcast || channel.broadcast === stream,
  );
}

/** The count of answers in a row that left the channel out, after one more answer. */
export function countMisses(misses: number, listed: boolean): number {
  return listed ? 0 : Math.min(misses + 1, answersBeforeCard);
}

export interface OfflineState {
  /** The control plane knows the channel; a broadcast that is no one's channel has no card. */
  channelExists: boolean;
  /** The address names a recording (a past broadcast or a clip's link), which plays instead. */
  recordingRequested: boolean;
  /** A recording is open, as when the viewer rewound live. */
  recordingOpen: boolean;
  /** The channel was live on this page. */
  seenLive: boolean;
  /** Directory answers in a row that left the channel out. */
  misses: number;
}

/**
 * The card shows once the directory says the channel is not live. A channel that was live on this
 * page needs two answers in a row, so a short reconnect does not flash the card.
 */
export function showsOfflineCard(state: OfflineState): boolean {
  if (!state.channelExists || state.recordingRequested || state.recordingOpen) return false;
  return state.misses >= (state.seenLive ? answersBeforeCard : 1);
}

/** The newest finished recording, or undefined when there is none. */
export function lastBroadcast(recordings: Recording[] | undefined): Recording | undefined {
  return sortRecordings(recordings?.filter((recording) => !recording.live) ?? [], "recent")[0];
}

/** "Last broadcast: Title, 3 days ago", with what the recording does not tell left out. */
export function lastBroadcastText(recording: Recording, now: number): string {
  // The age counts from the end of the broadcast, which is when the channel was last live.
  const started = Date.parse(recording.started_at ?? "");
  const age = Number.isNaN(started) ? undefined : agoText(started + recording.duration_ms, now);
  const detail = [recording.title?.trim(), age].filter(Boolean).join(", ");
  return detail ? `Last broadcast: ${detail}` : "Last broadcast";
}
