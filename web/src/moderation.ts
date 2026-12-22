// What the moderator console shows and how it words it: the shapes of the chat gateway's
// moderator calls (deploy/chat/README.md#moderator-console), the one-line description of an
// action in the log, and the on-screen list of a channel's messages. The page is
// components/Moderate.tsx.
import { followerLabel } from "../chat/modes.ts";

export interface Message {
  id: string;
  channel: string;
  user_id: string;
  user: string;
  text: string;
  received_at_ms: number;
}

export interface Held extends Message {
  reason:
    | "message rate"
    | "too many mentions"
    | "repeated message"
    | "link"
    | "blocked term"
    | "capitals"
    | "classifier";
  score?: number;
}

export interface Action {
  type:
    | "appeal"
    | "mix"
    | "automation"
    | "points_grant"
    | "points_remove"
    | "points_reset"
    | "poll"
    | "raidmode"
    | "log"
    | "hold"
    | "channel_info"
    | "note"
    | "report"
    | "warn"
    | "ack"
    | "grant"
    | "remove"
    | "vip"
    | "unvip"
    | "clip_reject"
    | "clip_skip"
    | "removeSuggestion"
    | "delete"
    | "timeout"
    | "ban"
    | "unban"
    | "slow"
    | "approve"
    | "reject"
    | "links"
    | "screening"
    | "nuke"
    | "deck_ai_budget"
    | "deck_ai_grant"
    | "deck_ai_revoke"
    | "deck_question_approve"
    | "deck_question_show"
    | "deck_question_hide"
    | "deck_question_answered"
    | "deck_approve"
    | "deck_reject"
    | "deck_grant"
    | "deck_remove"
    | "followers"
    | "emoteonly"
    | "delay"
    | "clear";
  channel: string;
  note?: string;
  rule_id?: string;
  id?: string;
  user_id?: string;
  user?: string;
  until_ms?: number;
  slow_seconds?: number;
  hold_links?: boolean;
  followers_only?: boolean;
  followers_seconds?: number;
  emote_only?: boolean;
  delay_seconds?: number;
  /** Who cleared chat, on the event the channel publishes. */
  by?: string;
  at_ms: number;
  moderator: string;
  seq: number;
  phrase?: string;
  changes?: { field: string; old: string; new: string }[];
  affected?: number;
  users?: number;
  window_seconds?: number;
}

export interface UserHistory {
  messages: Message[];
  actions: Action[];
}

/** How many of the channel's messages the console keeps on screen. */
export const MAX_SHOWN = 200;
/** How often the queue of held messages is read again. Viewers are not told a message was held. */
export const QUEUE_POLL_MS = 3000;

export const time = (ms: number) => new Date(ms).toLocaleTimeString();

function describeChange({ field, old, new: to }: NonNullable<Action["changes"]>[number]): string {
  if (field === "mature") return `turned the mature flag ${to === "true" ? "on" : "off"}`;
  return `changed the ${field} from “${old}” to “${to}”`;
}

/** One line for an action in the log: who did what, and when. */
export function describeAction(action: Action): string {
  const who = action.user || action.user_id;
  const what = {
    channel_info: action.changes?.map(describeChange).join(", "),
    appeal: `decided the appeal from ${who} (${action.rule_id})`,
    mix: `requested mix command ${action.phrase}`,
    automation: `posted a message for rule ${action.rule_id}`,
    points_grant: `granted ${action.affected} points to ${who}`,
    points_remove: `removed ${action.affected} points from ${who}`,
    points_reset: `reset channel points for ${action.users ?? 0} ${action.users === 1 ? "viewer" : "viewers"}`,
    poll: `started a poll about ${action.note}`,
    hold: `held a message from ${who} for ${action.rule_id}`,
    raidmode: action.until_ms
      ? `turned raid mode on until ${time(action.until_ms)}`
      : "turned raid mode off",
    log: `logged ${action.rule_id} from ${who}`,
    note: `added a private note about ${who}: ${action.note}`,
    report: `reported ${who} for ${action.note}`,
    warn: `warned ${who}`,
    ack: "acknowledged a warning",
    grant: `appointed ${who} as moderator`,
    remove: `removed ${who} as moderator`,
    vip: `made ${who} a VIP`,
    unvip: `removed ${who} as VIP`,
    clip_reject: `rejected clip room item #${action.id} from ${who} (${action.note})`,
    clip_skip: `skipped clip room item #${action.id} from ${who} (${action.note})`,
    removeSuggestion: `removed suggestion ${action.id} from ${who}`,
    delete: `deleted a message from ${who || "someone"}`,
    timeout: `timed out ${who} until ${time(action.until_ms ?? 0)}`,
    ban: `banned ${who}`,
    unban: `unbanned ${who}`,
    slow: action.slow_seconds
      ? `set slow mode to ${action.slow_seconds} s`
      : "turned slow mode off",
    approve: `approved a message from ${who}`,
    reject: `rejected a message from ${who}`,
    screening: "updated channel screening rules",
    deck_ai_budget: "changed the monthly AI limits",
    deck_ai_grant: "allowed AI summaries",
    deck_ai_revoke: "revoked access to AI summaries",
    deck_question_approve: "approved a viewer question",
    deck_question_show: "showed a viewer question on the overlay",
    deck_question_hide: "hid a viewer question from the overlay",
    deck_question_answered: "marked a viewer question answered",
    deck_approve: "approved a deck submission",
    deck_reject: "rejected a deck submission",
    deck_grant: `set deck permissions for ${who} (${action.phrase})`,
    deck_remove: `removed ${who} from the deck team`,
    nuke: `deleted ${action.affected ?? 0} messages from ${action.users ?? 0} users matching “${action.phrase}” over ${action.window_seconds} seconds`,
    links: action.hold_links ? "held messages with links" : "stopped holding messages with links",
    followers: !action.followers_only
      ? "turned followers-only chat off"
      : action.followers_seconds
        ? `set followers-only chat to ${followerLabel(action.followers_seconds)}`
        : "set followers-only chat to any follower",
    emoteonly: action.emote_only ? "turned emote-only chat on" : "turned emote-only chat off",
    delay: action.delay_seconds
      ? `set the chat delay to ${action.delay_seconds} s`
      : "turned the chat delay off",
    clear: "cleared chat",
  }[action.type];
  return `${time(action.at_ms)} ${action.moderator} ${what} in ${action.channel}`;
}

/**
 * The channel's messages with this one added, in server receive order. A message already shown
 * leaves the list as it is, and the oldest drop off past `MAX_SHOWN`.
 */
export function addMessage(shown: Message[], message: Message): Message[] {
  if (shown.some((other) => other.id === message.id)) return shown;
  const at = shown.findIndex((other) => other.received_at_ms > message.received_at_ms);
  const next = at < 0 ? [...shown, message] : [...shown.slice(0, at), message, ...shown.slice(at)];
  return next.length > MAX_SHOWN ? next.slice(next.length - MAX_SHOWN) : next;
}

/**
 * The channel's messages without those a user sent up to `atMs`, as when they are timed out or
 * banned. The list stays as it is if none go.
 */
export function withoutUser(shown: Message[], userId: string, atMs: number): Message[] {
  const kept = shown.filter((m) => m.user_id !== userId || m.received_at_ms > atMs);
  return kept.length === shown.length ? shown : kept;
}

/** The time-out lengths the chat column offers besides a custom one. */
export const TIMEOUT_PRESETS = [
  { seconds: 60, label: "1 minute" },
  { seconds: 600, label: "10 minutes" },
  { seconds: 3600, label: "1 hour" },
  { seconds: 86400, label: "1 day" },
] as const;

export const TIMEOUT_UNITS = { minutes: 60, hours: 3600, days: 86400 } as const;
/** The longest time-out the chat service accepts: 14 days. */
export const MAX_TIMEOUT_SECONDS = 14 * 86400;

/** A custom time-out's length in seconds, or why it cannot be. */
export function customTimeout(
  amount: number,
  unit: keyof typeof TIMEOUT_UNITS,
): { seconds: number } | { error: string } {
  const seconds = amount * TIMEOUT_UNITS[unit];
  if (!Number.isInteger(amount) || seconds < 60 || seconds > MAX_TIMEOUT_SECONDS) {
    return { error: "Choose a whole length from 1 minute to 14 days." };
  }
  return { seconds };
}

/**
 * Whether a user is banned from a channel, and when a time-out there ends (0 if none or over),
 * from the actions against them, newest first: the latest time-out counts, and an unban ends
 * everything before it.
 */
export function restriction(
  actions: readonly Action[],
  channel: string,
  now: number,
): { banned: boolean; timeoutUntil: number } {
  let banned = false;
  let timeoutUntil = 0;
  let timedOut = false;
  for (const action of actions) {
    if (action.channel !== channel) continue;
    if (action.type === "unban") break;
    if (action.type === "ban") banned = true;
    if (action.type === "timeout" && !timedOut) {
      timedOut = true;
      if ((action.until_ms ?? 0) > now) timeoutUntil = action.until_ms ?? 0;
    }
  }
  return { banned, timeoutUntil };
}
