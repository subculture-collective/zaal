// Chat beside a recording: the messages the channel received while it was live, each shown
// once the picture reaches the time the chat service received it. No DOM, so it runs under
// `node --test`. See README.md.

import type { Identity } from "./identity.ts";
import type { Reply } from "./replies.ts";
import type { ChatLine } from "./room.ts";

export interface ReplayMessage extends Identity {
  id: string;
  user_id: string;
  user: string;
  text: string;
  /** When the chat service received the message, in Unix milliseconds. */
  received_at_ms: number;
  reply?: Reply;
}

interface Page {
  messages: ReplayMessage[];
  /** When not 0, asks for the next page. */
  next?: number;
}

/**
 * Reads every message of `channel` received from `fromMs` to `toMs` through `chat:replay`,
 * page by page, in server time order.
 */
export async function loadReplay(
  rpc: (method: string, data: unknown) => Promise<{ data: Page }>,
  channel: string,
  fromMs: number,
  toMs: number,
): Promise<ReplayMessage[]> {
  const messages: ReplayMessage[] = [];
  let after = 0;
  do {
    const { data } = await rpc("chat:replay", {
      channel,
      from_ms: fromMs,
      to_ms: toMs,
      after,
    });
    messages.push(...data.messages);
    after = data.next ?? 0;
  } while (after);
  // A message held for review is logged when it is approved, out of time order.
  return messages.sort((a, b) => a.received_at_ms - b.received_at_ms || a.id.localeCompare(b.id));
}

/**
 * How many of `messages`, sorted by server time, the picture has reached: those received at
 * or before `frameTime`, the capture time of the frame on screen. Undefined, as for a
 * recording with no clock, reaches them all.
 */
export function reached(messages: readonly ReplayMessage[], frameTime: number | undefined): number {
  if (frameTime === undefined) return messages.length;
  let low = 0;
  let high = messages.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (messages[middle].received_at_ms <= frameTime) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Where a recording starts, and how long it runs, as the chat service's clock sees it. */
export interface RecordingSpan {
  /** Capture time of the first stored frame, in Unix milliseconds. */
  startedMs: number;
  durationMs: number;
}

/**
 * A message's place in the recording, in milliseconds from its start: the inverse of the
 * frame time `reached` is given (the recording's start plus the playback position). A message
 * from before the first frame is at 0 and one from after the last is at the end.
 */
export function videoTimeMs(
  receivedAtMs: number,
  { startedMs, durationMs }: RecordingSpan,
): number {
  return Math.round(Math.min(Math.max(receivedAtMs - startedMs, 0), Math.max(durationMs, 0)));
}

/**
 * A replayed message as a line of the chat log. With the recording it is in, the line also
 * says where in the video the message falls.
 */
export function replayLine(
  message: ReplayMessage,
  ordinal: number,
  recording?: RecordingSpan,
): ChatLine {
  return {
    id: message.id,
    userId: message.user_id,
    user: message.user,
    text: message.text,
    color: message.color,
    badges: message.badges,
    ...(message.rule_id ? { rule_id: message.rule_id } : {}),
    receivedAtMs: message.received_at_ms,
    ordinal,
    pending: false,
    reply: message.reply,
    ...(recording && { videoMs: videoTimeMs(message.received_at_ms, recording) }),
  };
}
