// The player's keyboard shortcuts, in one table: the key handler in
// components/player/PlayerFrame.tsx looks a key press up here, and the Keyboard shortcuts dialog
// (components/player/ShortcutsDialog.tsx) lists the same rows, so the list cannot drift from what
// the keys do. No DOM, so it runs under `node --test`. The chat column has its own table
// (web/chat/shortcuts.ts) and takes only keys this one leaves.

export type PlayerAction =
  | "play"
  | "mute"
  | "fullscreen"
  | "pip"
  | "theater"
  | "volumeUp"
  | "volumeDown"
  | "back"
  | "forward"
  | "clip"
  | "help";

/** What a page has to offer for a shortcut to apply. */
export type Need = "pip" | "theater" | "seek" | "clip";

/** What the page offers now. */
export type Offer = Record<Need, boolean>;

/** A key that carries out a shortcut: by `key` value, or by physical key with Alt held. */
export type Chord = { key: string } | { code: string; alt: true };

export interface PlayerKey {
  action: PlayerAction;
  /** What the dialog shows, one `<kbd>` each; the keys are alternatives. */
  keys: readonly string[];
  /** The key presses that carry it out; a letter is matched in either letter case. */
  chords: readonly Chord[];
  /** What it does, in a few words. */
  label: string;
  /** It applies only where the page offers this; without one, on live streams and recordings. */
  needs?: Need;
  /** When it applies, if not always. */
  note?: string;
}

/** Seconds that j, l and the left and right arrows move a recording. */
export const SEEK_SECONDS = 10;

export const PLAYER_KEYS: readonly PlayerKey[] = [
  {
    action: "play",
    keys: ["k", "Space"],
    chords: [{ key: "k" }, { key: " " }],
    label: "Play or pause",
  },
  { action: "mute", keys: ["m"], chords: [{ key: "m" }], label: "Mute or unmute" },
  {
    action: "volumeUp",
    keys: ["↑"],
    chords: [{ key: "ArrowUp" }],
    label: "Volume up",
  },
  {
    action: "volumeDown",
    keys: ["↓"],
    chords: [{ key: "ArrowDown" }],
    label: "Volume down",
  },
  {
    action: "back",
    keys: ["j", "←"],
    chords: [{ key: "j" }, { key: "ArrowLeft" }],
    label: `Back ${SEEK_SECONDS} seconds`,
    needs: "seek",
    note: "Recordings, and live streams you have rewound",
  },
  {
    action: "forward",
    keys: ["l", "→"],
    chords: [{ key: "l" }, { key: "ArrowRight" }],
    label: `Forward ${SEEK_SECONDS} seconds`,
    needs: "seek",
    note: "Recordings, and live streams you have rewound",
  },
  { action: "fullscreen", keys: ["f"], chords: [{ key: "f" }], label: "Full screen" },
  {
    action: "theater",
    keys: ["t"],
    chords: [{ key: "t" }],
    label: "Theater mode",
    needs: "theater",
  },
  {
    action: "pip",
    keys: ["i"],
    chords: [{ key: "i" }],
    label: "Picture in picture",
    needs: "pip",
  },
  {
    action: "clip",
    keys: ["Alt+X"],
    // The physical key: Option+X types a symbol on macOS, so `key` is not "x" there.
    chords: [{ code: "KeyX", alt: true }],
    label: "Make a clip",
    needs: "clip",
    note: "When signed in",
  },
  { action: "help", keys: ["?"], chords: [{ key: "?" }], label: "Show this list" },
];

/** The parts of a key press that decide it. */
export interface Press {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** Something already handled the press, such as an arrow in the chat's picker. */
  defaultPrevented: boolean;
}

/** Where the press landed. */
export interface Place {
  /** The element's tag name, in any letter case; empty when the target is not an element. */
  tag: string;
  /** The element's `type`, for an input. */
  inputType?: string;
  /** The element is contenteditable. */
  editable: boolean;
  /** The element is inside a dialog, which has the keys for itself. */
  inDialog: boolean;
}

/** Whether the focus is on a field the viewer types in, or in a dialog. */
export function isTyping({ tag, inputType, editable, inDialog }: Place): boolean {
  if (inDialog || editable) return true;
  const name = tag.toUpperCase();
  if (name === "TEXTAREA" || name === "SELECT") return true;
  // A range input, such as the volume slider, takes the arrows itself but is not typing.
  return name === "INPUT" && inputType !== "range";
}

/** The rows that apply where the page offers `offer`, in the order the dialog lists them. */
export function offeredKeys(offer: Offer): PlayerKey[] {
  return PLAYER_KEYS.filter((entry) => !entry.needs || offer[entry.needs]);
}

function matches(chord: Chord, press: Press): boolean {
  if (press.ctrlKey || press.metaKey) return false;
  if ("code" in chord) return press.code === chord.code && press.altKey && !press.shiftKey;
  if (press.altKey) return false;
  // Shift is free: it makes "?" on most layouts, and a held Shift or Caps Lock leaves a letter a
  // shortcut.
  const key = press.key.length === 1 ? press.key.toLowerCase() : press.key;
  return key === chord.key;
}

/**
 * Which shortcut a key press is, or undefined when the player should leave it alone: something
 * handled it, the focus is in a field or a dialog, Ctrl or Meta is held, or the page does not
 * offer the shortcut.
 */
export function playerAction(press: Press, place: Place, offer: Offer): PlayerAction | undefined {
  if (press.defaultPrevented || isTyping(place)) return undefined;
  const found = offeredKeys(offer).find((entry) =>
    entry.chords.some((chord) => matches(chord, press)),
  );
  if (!found) return undefined;
  // Space would also press a focused button.
  if (press.key === " " && place.tag.toUpperCase() === "BUTTON") return undefined;
  return found.action;
}
