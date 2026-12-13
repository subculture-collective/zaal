// The chat rules of the channels this page shows chat for, shared by the send box (which asks a
// viewer to agree on their first focus) and the settings menu (which shows them again). One read
// of a channel's info per page; the pure parts are in web/chat/rules.ts.
import { useEffect, useSyncExternalStore } from "react";
import { agree, hasAgreed, parseRules, type Rules, rulesChannel } from "../chat/rules.ts";
import { infoPath } from "./channel-info.ts";

interface State {
  rules: Rules | null;
  /** The card is showing. */
  open: boolean;
  /** The version the viewer closed without agreeing, so focus does not bring it straight back. */
  dismissed: number | null;
}

const none: State = { rules: null, open: false, dismissed: null };
const states = new Map<string, State>();
const requested = new Set<string>();
const listeners = new Set<() => void>();

const read = (channel: string) => states.get(channel) ?? none;

function write(channel: string, change: Partial<State>): void {
  states.set(channel, { ...read(channel), ...change });
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function load(channel: string): void {
  if (requested.has(channel)) return;
  requested.add(channel);
  fetch(infoPath(channel), { signal: AbortSignal.timeout(5000) })
    .then((response) => (response.ok ? response.json() : null))
    .then((info: unknown) => write(channel, { rules: parseRules(info) }))
    // A channel whose rules cannot be read behaves as one without; the next page asks again.
    .catch(() => requested.delete(channel));
}

export interface ChatRules {
  /** The channel's rules, once read; null for none, for a chat that is not a user's, or while reading. */
  rules: Rules | null;
  open: boolean;
  /** The viewer focused the send box: show the card if they have not agreed to these rules. */
  ask: () => void;
  /** Show the card again, from the settings menu. */
  show: () => void;
  /** Close the card; `agreed` keeps that the viewer agreed to this version. */
  close: (agreed: boolean) => void;
}

/** The rules of the channel a chat belongs to (`chat:<broadcast>`). */
export function useChatRules(chat: string | undefined): ChatRules {
  const channel = chat === undefined ? undefined : rulesChannel(chat);
  useEffect(() => {
    if (channel) load(channel);
  }, [channel]);
  const state = useSyncExternalStore(subscribe, () => (channel ? read(channel) : none));
  return {
    rules: state.rules,
    open: state.open,
    ask: () => {
      const { rules, dismissed } = state;
      if (
        channel &&
        rules &&
        dismissed !== rules.version &&
        !hasAgreed(storage(), channel, rules)
      ) {
        write(channel, { open: true });
      }
    },
    show: () => {
      if (channel && state.rules) write(channel, { open: true });
    },
    close: (agreed) => {
      if (!channel) return;
      const { rules } = state;
      if (agreed && rules) agree(storage(), channel, rules);
      write(channel, { open: false, dismissed: !agreed && rules ? rules.version : null });
    },
  };
}
