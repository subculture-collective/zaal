// The producer desk's quick actions: the catalogue, the streamer's chosen set, and the chat modes
// the toggles show. No DOM, so it runs under `node --test`.
import { followerLabel, slowLabel } from "../chat/modes.ts";

export const QUICK_ACTIONS = {
  marker: "Add marker",
  note: "Add marker with description",
  clip: "Clip that",
  info: "Edit stream info",
  raid: "Raid a channel",
  poll: "Start a poll",
  clear: "Clear chat",
  emoteonly: "Emote-only",
  followers: "Followers-only",
  slow: "Slow mode",
  raidmode: "Raid mode",
} as const;

export type ActionId = keyof typeof QUICK_ACTIONS;
export type Toggle = "emoteonly" | "followers" | "slow" | "raidmode";

export const ACTION_IDS = Object.keys(QUICK_ACTIONS) as ActionId[];

export const DEFAULT_ACTIONS: ActionId[] = ["marker", "clip", "poll", "raid", "slow"];

/** The interval the slow mode toggle turns on; chat settings offer the others. */
export const QUICK_SLOW_SECONDS = 30;

export const isToggle = (id: ActionId): id is Toggle =>
  id === "emoteonly" || id === "followers" || id === "slow" || id === "raidmode";

// The server keeps no preferences for the desk, so each account's set stays in this browser.
export const storageKey = (channel: string) => `zaal-desk-quick-actions:${channel}`;

type Store = Pick<Storage, "getItem" | "setItem">;

/** The saved set, or the default for a streamer who has not chosen one. An empty set stays empty. */
export function loadActions(channel: string, store: () => Store): ActionId[] {
  try {
    const saved = JSON.parse(store().getItem(storageKey(channel)) ?? "null");
    if (Array.isArray(saved))
      return [...new Set(saved.filter((id): id is ActionId => ACTION_IDS.includes(id)))];
  } catch {
    // Storage is blocked or holds something else.
  }
  return DEFAULT_ACTIONS;
}

export function saveActions(channel: string, actions: ActionId[], store: () => Store) {
  try {
    store().setItem(storageKey(channel), JSON.stringify(actions));
  } catch {
    // The choice then lasts until the page is left.
  }
}

/** Moves an action one place earlier (-1) or later (1). */
export function moveAction(actions: ActionId[], id: ActionId, step: -1 | 1): ActionId[] {
  const from = actions.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= actions.length) return actions;
  const next = [...actions];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export interface ChatModes {
  slowSeconds: number;
  followersOnly: boolean;
  followersSeconds: number;
  emoteOnly: boolean;
  holdLinks: boolean;
  delaySeconds: number;
  /** When raid mode ends; 0 is off. */
  raidUntil: number;
}

/** The fields of a chat event, or of an RPC's reply, that change a mode. */
export interface ModeEvent {
  type?: string;
  slow_seconds?: number;
  followers_only?: boolean;
  followers_seconds?: number;
  emote_only?: boolean;
  hold_links?: boolean;
  delay_seconds?: number;
  until_ms?: number;
}

/** The modes from the room of a chat:history reply and the until_ms of chat:raidmode. */
export function roomModes(
  room: {
    slow_seconds: number;
    followers_only: boolean;
    followers_seconds: number;
    emote_only: boolean;
    hold_links?: boolean;
    delay_seconds?: number;
  },
  raidUntil = 0,
): ChatModes {
  return {
    slowSeconds: room.slow_seconds,
    followersOnly: room.followers_only,
    followersSeconds: room.followers_seconds,
    emoteOnly: room.emote_only,
    holdLinks: Boolean(room.hold_links),
    delaySeconds: room.delay_seconds ?? 0,
    raidUntil,
  };
}

export function applyMode(modes: ChatModes, event: ModeEvent): ChatModes {
  switch (event.type) {
    case "slow":
      return { ...modes, slowSeconds: event.slow_seconds ?? 0 };
    case "followers":
      return {
        ...modes,
        followersOnly: Boolean(event.followers_only),
        followersSeconds: event.followers_seconds ?? 0,
      };
    case "emoteonly":
      return { ...modes, emoteOnly: Boolean(event.emote_only) };
    case "links":
      return { ...modes, holdLinks: Boolean(event.hold_links) };
    case "delay":
      return { ...modes, delaySeconds: event.delay_seconds ?? 0 };
    case "raidmode":
      return { ...modes, raidUntil: event.until_ms ?? 0 };
    default:
      return modes;
  }
}

/** Whether a toggle is on, and what to show beside its name. */
export function toggleState(id: Toggle, modes: ChatModes, now: number) {
  const state = (on: boolean, detail: string) => ({ on, text: on ? `On${detail}` : "Off" });
  switch (id) {
    case "slow":
      return state(modes.slowSeconds > 0, ` · ${slowLabel(modes.slowSeconds)}`);
    case "followers":
      return state(
        modes.followersOnly,
        ` · ${followerLabel(modes.followersSeconds).toLowerCase()}`,
      );
    case "emoteonly":
      return state(modes.emoteOnly, "");
    case "raidmode":
      return state(
        modes.raidUntil > now,
        ` until ${new Date(modes.raidUntil).toLocaleTimeString()}`,
      );
  }
}

/** The chat RPC's arguments that turn a toggle the other way. */
export function toggleArgs(id: Toggle, modes: ChatModes, now: number): Record<string, unknown> {
  const { on } = toggleState(id, modes, now);
  if (id === "slow") return { seconds: on ? 0 : QUICK_SLOW_SECONDS };
  if (id === "followers") return { on: !on, seconds: 0 };
  return { on: !on };
}
