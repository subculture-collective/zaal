// The chat column's keyboard shortcuts: which key is which, and whether a key press is one, given
// where the focus was. Single keys the player does not use (it takes k, space, m, f, i, t, j, l and
// the arrows), so they work from anywhere on the page. No DOM, so it runs under `node --test`;
// the React side is web/src/components/useChatShortcuts.ts.
import { TEXT_SIZES, type TextSize } from "./settings.ts";

export type ShortcutAction = "box" | "newest" | "larger" | "smaller" | "picker" | "settings";

/** The parts of a key press that decide it. */
export interface Press {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  /** Something already handled the press. */
  defaultPrevented: boolean;
}

/** Where the press landed. */
export interface Place {
  /** The element's tag name, in any letter case; empty when the target is not an element. */
  tag: string;
  /** The element is contenteditable. */
  editable: boolean;
  /** The element is inside a dialog, which has the keys for itself. */
  inDialog: boolean;
}

export interface Shortcut {
  action: ShortcutAction;
  /** What the menu shows, one `<kbd>` each. */
  keys: readonly string[];
  /** The `key` values that carry it out; a letter is matched in either letter case. */
  match: readonly string[];
  label: string;
}

export const SHORTCUTS: readonly Shortcut[] = [
  { action: "box", keys: ["c"], match: ["c"], label: "Write a message" },
  { action: "newest", keys: ["n"], match: ["n"], label: "Jump to the newest message" },
  { action: "larger", keys: ["+"], match: ["+", "="], label: "Larger text" },
  { action: "smaller", keys: ["-"], match: ["-", "_"], label: "Smaller text" },
  { action: "picker", keys: ["e"], match: ["e"], label: "Open or close emoji and emotes" },
  { action: "settings", keys: ["s"], match: ["s"], label: "Open or close chat settings" },
];

/** Whether the focus is somewhere the viewer types, or a dialog that has its own keys. */
export function typing({ tag, editable, inDialog }: Place): boolean {
  const name = tag.toLowerCase();
  return editable || inDialog || name === "input" || name === "textarea" || name === "select";
}

/**
 * The shortcut a key press is, or none. Nothing counts while typing, with Ctrl, Meta or Alt
 * held (browser and system shortcuts), when held down, or when another handler took it.
 * Shift only goes with `+`, which is typed with it on most keyboards, and with `_`.
 */
export function shortcutFor(press: Press, place: Place): ShortcutAction | null {
  if (press.defaultPrevented || press.repeat) return null;
  if (press.ctrlKey || press.metaKey || press.altKey || typing(place)) return null;
  const letter = press.key.length === 1 && /\p{L}/u.test(press.key);
  if (letter && press.shiftKey) return null;
  const key = letter ? press.key.toLowerCase() : press.key;
  return SHORTCUTS.find((shortcut) => shortcut.match.includes(key))?.action ?? null;
}

/** The text size one step up or down from `size`, held at the smallest and the largest. */
export function stepTextSize(size: TextSize, direction: 1 | -1): TextSize {
  const at = TEXT_SIZES.indexOf(size) + direction;
  return TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, at))];
}
