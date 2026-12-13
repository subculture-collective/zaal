// A channel's chat rules, which the send box shows a viewer before their first message. The
// streamer writes them in their channel settings (control/channel); the viewer agrees once per
// channel and per version of the rules, and the browser keeps that in localStorage. No DOM beyond
// the storage, so it runs under `node --test`.
import { channelOfStream } from "../src/channel-info.ts";

/** The text and edit counter the control plane keeps; the counter changes with the text. */
export interface Rules {
  text: string;
  version: number;
}

/** The part of the Web Storage API this uses; localStorage in the browser. */
export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const agreedKey = (channel: string) => `zaal-chat-rules:${channel}`;

/** The channel a chat belongs to: `alice` for `chat:alice.hang`; undefined for any other chat. */
export function rulesChannel(chat: string): string | undefined {
  return channelOfStream(chat.replace(/^chat:/, ""));
}

/** The rules in a channel's info, or null when it has none. */
export function parseRules(info: unknown): Rules | null {
  const { rules, rules_version } = (info ?? {}) as Record<string, unknown>;
  if (typeof rules !== "string" || typeof rules_version !== "number") return null;
  return rules.trim() === "" ? null : { text: rules, version: rules_version };
}

/** Whether the viewer agreed to this version of the channel's rules in this browser. */
export function hasAgreed(store: Store | undefined, channel: string, rules: Rules): boolean {
  try {
    return store?.getItem(agreedKey(channel)) === String(rules.version);
  } catch {
    return false;
  }
}

/** Keeps that the viewer agreed to these rules; a browser that refuses storage asks again. */
export function agree(store: Store | undefined, channel: string, rules: Rules): void {
  try {
    store?.setItem(agreedKey(channel), String(rules.version));
  } catch {
    // Asked again next time.
  }
}
