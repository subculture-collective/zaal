// The viewer's chat settings, kept in localStorage so that they follow the viewer to every
// channel and to the pop-out chat page, and a change in one tab reaches the others. The store
// is a plain module the panel reads through `useSyncExternalStore`; reading and writing
// storage is guarded, as a browser may refuse it. No DOM beyond `localStorage`, so the parsing
// runs under `node --test`.

export const TEXT_SIZES = ["small", "medium", "large", "xlarge"] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

/** The hour cycle of the times on rows: the browser's own, or 12 or 24 hours. */
export const CLOCKS = ["auto", "12", "24"] as const;
export type Clock = (typeof CLOCKS)[number];

/** When the log holds still for reading: only when scrolled up, or also under the pointer. */
export const PAUSE_MODES = ["hover", "scroll"] as const;
export type PauseMode = (typeof PAUSE_MODES)[number];

/** A user the viewer hid, by account; the name is only for the list in the menu. */
export interface HiddenUser {
  id: string;
  name: string;
}

export interface ChatSettings {
  textSize: TextSize;
  timestamps: boolean;
  /** The hour cycle of the timestamps; "auto" is the browser locale's. */
  clock: Clock;
  /** Role badges before names. */
  badges: boolean;
  /** Animated emotes move; off shows their first frame. Null follows the browser's reduced-motion setting. */
  emoteAnimations: boolean | null;
  /** A card about a link, on resting the pointer on it; off asks the service for nothing. */
  linkPreviews: boolean;
  /** Show the channel prediction above the chat log. */
  predictions: boolean;
  /** Rows with no space between them. */
  compact: boolean;
  /** Every other row on a tinted background. */
  striped: boolean;
  /** Names in the colour chat gave them; off shows them in the text colour. */
  colors: boolean;
  /** Words that highlight a message like a mention. */
  words: string[];
  hidden: HiddenUser[];
  /** The Channel modes section, for moderators; off leaves them the viewers' menu. */
  modes: boolean;
  /** A short sound for a mention or reply that comes in while the page is hidden. */
  mentionSound: boolean;
  /** "hover" also holds the log while a mouse pointer is over it; touch never does. */
  pause: PauseMode;
}

export const defaultSettings: ChatSettings = {
  textSize: "medium",
  timestamps: true,
  clock: "auto",
  badges: true,
  emoteAnimations: null,
  predictions: true,
  linkPreviews: true,
  compact: false,
  striped: false,
  colors: true,
  words: [],
  hidden: [],
  modes: true,
  mentionSound: false,
  pause: "hover",
};

const KEY = "zaal-chat-settings";
export const MAX_WORDS = 30;
export const MAX_WORD_LENGTH = 40;

/** The words in a comma- or line-separated list, each once, in any letter case. */
export function parseWords(text: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const part of text.split(/[,\n]/)) {
    const word = part.trim().slice(0, MAX_WORD_LENGTH);
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    words.push(word);
  }
  return words.slice(0, MAX_WORDS);
}

/** The settings saved as `raw`; anything missing or of the wrong kind is the default. */
export function parseSettings(raw: string | null): ChatSettings {
  let saved: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? "");
    if (parsed && typeof parsed === "object") saved = parsed as Record<string, unknown>;
  } catch {
    // Not saved yet, or not ours.
  }
  const flag = (
    name:
      | "timestamps"
      | "badges"
      | "predictions"
      | "linkPreviews"
      | "compact"
      | "striped"
      | "colors"
      | "modes"
      | "mentionSound",
  ) => (typeof saved[name] === "boolean" ? saved[name] : defaultSettings[name]);
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  return {
    textSize: TEXT_SIZES.find((size) => size === saved.textSize) ?? defaultSettings.textSize,
    timestamps: flag("timestamps"),
    clock: CLOCKS.find((clock) => clock === saved.clock) ?? defaultSettings.clock,
    badges: flag("badges"),
    emoteAnimations:
      typeof saved.emoteAnimations === "boolean"
        ? saved.emoteAnimations
        : defaultSettings.emoteAnimations,
    predictions: flag("predictions"),
    linkPreviews: flag("linkPreviews"),
    compact: flag("compact"),
    striped: flag("striped"),
    colors: flag("colors"),
    words: parseWords(
      list(saved.words)
        .filter((word) => typeof word === "string")
        .join(","),
    ),
    hidden: list(saved.hidden).flatMap((user) => {
      const { id, name } = (user ?? {}) as Record<string, unknown>;
      return typeof id === "string" && typeof name === "string" ? [{ id, name }] : [];
    }),
    modes: flag("modes"),
    mentionSound: flag("mentionSound"),
    pause: PAUSE_MODES.find((mode) => mode === saved.pause) ?? defaultSettings.pause,
  };
}

let current: ChatSettings | undefined;
const listeners = new Set<() => void>();

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** The settings now; the same object until they change. */
export function getSettings(): ChatSettings {
  current ??= parseSettings(storage()?.getItem(KEY) ?? null);
  return current;
}

/** Changes some settings, for every page that reads them. */
export function updateSettings(change: Partial<ChatSettings>): void {
  current = { ...getSettings(), ...change };
  try {
    storage()?.setItem(KEY, JSON.stringify(current));
  } catch {
    // Kept for this page only.
  }
  for (const listener of listeners) listener();
}

/** Calls `listener` after any change here or in another tab. */
export function subscribeSettings(listener: () => void): () => void {
  const changed = (event: StorageEvent) => {
    if (event.key !== KEY && event.key !== null) return;
    current = parseSettings(event.newValue);
    listener();
  };
  listeners.add(listener);
  globalThis.addEventListener("storage", changed);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener("storage", changed);
  };
}
