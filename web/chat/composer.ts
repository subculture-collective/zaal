// What the send box says before a viewer sends: the character count, and whether a ban, a
// time-out, followers-only chat or slow mode stops them, and for how long. No DOM, so it runs
// under `node --test`.
import { followerLabel } from "./modes.ts";
import type { RoomRules } from "./room.ts";

/** The chat service's limit, in characters (code points), as in deploy/chat/README.md. */
export const MAX_CHARS = 500;

/** Characters as the chat service counts them: code points, not UTF-16 units. */
export function countChars(text: string): number {
  return [...text].length;
}

export interface Block {
  /** What to show the viewer. */
  text: string;
  /** Milliseconds until it ends; undefined while it lasts until a moderator lifts it. */
  leftMs?: number;
  /** Following the channel lifts it. */
  follow?: boolean;
}

/**
 * When followers-only chat lets this viewer chat, in local `Date.now()` time; 0 when it does
 * not stop them or how long they have followed is not known.
 */
export function followersOpenAt(room: RoomRules): number {
  if (!room.followersOnly || !room.following || !room.followedAt) return 0;
  return room.followedAt + room.followersSeconds * 1000;
}

/** Why this viewer cannot send at `now` (local `Date.now()` time), or null if they can. */
export function sendBlock(room: RoomRules, now: number): Block | null {
  if (room.banned) return { text: "You are banned from this channel." };
  if (room.timeoutUntil > now) {
    const leftMs = room.timeoutUntil - now;
    return { text: `You are timed out for another ${formatWait(leftMs)}.`, leftMs };
  }
  if (room.followersOnly && !room.following) {
    return { text: "Followers-only chat: follow this channel to chat.", follow: true };
  }
  if (followersOpenAt(room) > now) {
    const leftMs = followersOpenAt(room) - now;
    return { text: `Followers-only chat: you can chat in ${formatWait(leftMs)}.`, leftMs };
  }
  if (room.nextSendAt > now) {
    const leftMs = room.nextSendAt - now;
    return { text: `Slow mode: you can send again in ${formatWait(leftMs)}.`, leftMs };
  }
  return null;
}

/** The room's standing rules, for a line above the send box. */
export function roomRules(room: RoomRules): string[] {
  const rules: string[] = [];
  // Who this viewer is, if the limits below do not hold them.
  const skips = room.moderator ? "moderators" : room.vip ? "VIPs" : "";
  if (room.slowSeconds > 0) {
    rules.push(
      skips
        ? `Slow mode is on (${formatWait(room.slowSeconds * 1000)}); ${skips} skip it.`
        : `Slow mode: one message every ${formatWait(room.slowSeconds * 1000)}.`,
    );
  }
  if (room.holdLinks) {
    rules.push(
      room.vip && !room.moderator
        ? "Messages with links are held for review; VIPs skip it."
        : "Messages with links wait for a moderator.",
    );
  }
  if (room.delaySeconds > 0) {
    const wait = formatWait(room.delaySeconds * 1000);
    rules.push(
      room.moderator
        ? `Chat delay is on (${wait}); moderators see messages at once.`
        : `Chat delay: others see messages after ${wait}.`,
    );
  }
  if (room.emoteOnly) {
    rules.push(
      room.moderator
        ? "Emote-only chat is on; moderators skip it."
        : "Emote-only chat: send only emotes and emoji.",
    );
  }
  if (room.followersOnly) {
    const age = room.followersSeconds ? followerLabel(room.followersSeconds) : "";
    if (skips) {
      rules.push(`Followers-only chat is on (${age || "any follower"}); ${skips} skip it.`);
    } else {
      rules.push(
        age ? `Only those who have followed for ${age} can chat.` : "Only followers can chat.",
      );
    }
  }
  return rules;
}

/** A wait rounded up to whole seconds: "45s", "4m 12s", "2h 5m", "3d 4h". */
export function formatWait(ms: number): string {
  let seconds = Math.max(1, Math.ceil(ms / 1000));
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  seconds %= 60;
  if (days) return hours ? `${days}d ${hours}h` : `${days}d`;
  if (hours) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}
