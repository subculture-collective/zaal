// Suggestions over the send box as the viewer types: a name after `@`, an emoji after `:`, a
// channel emote for a bare word, a slash command and the name it takes. The box is a combobox:
// the focus stays in it and the list is followed with aria-activedescendant. What is suggested is
// decided in web/chat/complete.ts.
import {
  type FocusEvent,
  type KeyboardEvent,
  type SyntheticEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { commandsFor } from "../../chat/commands.ts";
import {
  completionSpacing,
  recentChatters,
  type Suggestion,
  suggest,
  type Trigger,
  triggerAt,
} from "../../chat/complete.ts";
import { insertAt, type Spacing } from "../../chat/insert.ts";
import type { ChatLine } from "../../chat/room.ts";
import { getSettings, subscribeSettings } from "../../chat/settings.ts";
import type { Emote } from "../emotes.ts";
import { ChatEmote } from "./ChatEmote.tsx";
import { useEmojiGroups } from "./ChatPicker.tsx";

interface Options {
  idPrefix: string;
  /** The box's text. */
  text: string;
  lines: readonly ChatLine[];
  viewer: string | null;
  emotes: ReadonlyMap<string, Emote> | undefined;
  /** Whether the viewer moderates, for the commands offered. */
  moderator: boolean;
  /** Replaces the box's text from `start` to `end`; false if the result would be too long. */
  put: (start: number, end: number, piece: string, spacing: Spacing) => boolean;
}

/** What the viewer's last typing asked for, and which suggestion the arrow keys are on. */
interface Typing {
  trigger: Trigger;
  /** The box's text then; other text has left the suggestions behind. */
  text: string;
  /** The chosen suggestion; -1 for none. */
  active: number;
  /**
   * Tab put the chosen suggestion in the box, from the trigger's start to here, its trailing
   * space included; the next Tab or Shift+Tab swaps it for the next or previous one.
   */
  placed?: number;
}

/**
 * Completion for the send box. `input` goes on the box, `typed` runs on each change, `key`
 * first on each key (true when it took it) and `list` goes in the send form, which it opens
 * upward from.
 */
export function useCompletion({ idPrefix, text, lines, viewer, emotes, moderator, put }: Options) {
  const [typing, setTyping] = useState<Typing | null>(null);
  const live = typing?.text === text ? typing : null;
  const trigger = live?.trigger;
  const groups = useEmojiGroups(trigger?.kind === "emoji");
  const names = trigger?.kind === "name" || trigger?.kind === "user";
  const { hidden } = useSyncExternalStore(subscribeSettings, getSettings);
  const chatters = useMemo(
    () => (names ? recentChatters(lines, viewer, hidden) : []),
    [names, lines, viewer, hidden],
  );
  const commands = useMemo(() => commandsFor(moderator), [moderator]);
  const items = useMemo(
    () => (trigger ? suggest(trigger, { chatters, emotes, emoji: groups, commands }) : []),
    [trigger, chatters, emotes, groups, commands],
  );
  const open = items.length > 0;
  const active = live ? Math.min(live.active, items.length - 1) : -1;
  const listId = `${idPrefix}suggestions`;
  const optionId = (index: number) => `${listId}-${index}`;

  function accept(index: number) {
    setTyping(null);
    if (trigger)
      put(trigger.start, live?.placed ?? trigger.end, items[index].insert, completionSpacing);
  }

  /** Puts a suggestion in the box and keeps the list open, so that Tab can go on to the next. */
  function place(index: number) {
    if (!trigger || !live) return;
    const end = live.placed ?? trigger.end;
    const { insert } = items[index];
    const next = insertAt(text, trigger.start, end, insert, completionSpacing);
    // Too long: the box stays as it is.
    if (!next || !put(trigger.start, end, insert, completionSpacing)) return;
    setTyping({ ...live, text: next.text, active: index, placed: next.caret });
  }

  function choose(active: number) {
    // Once Tab has put one in the box, the arrows swap it too.
    if (live?.placed !== undefined) place(active);
    else if (live) setTyping({ ...live, active });
  }

  const typed = (box: HTMLInputElement) => {
    const asked = triggerAt(box.value, box.selectionStart ?? box.value.length);
    // A bare word's, a command's and a command's name's lists are only offered: Enter sends.
    const offered = ["emote", "command", "user"].includes(asked?.kind ?? "");
    setTyping(asked && { trigger: asked, text: box.value, active: offered ? -1 : 0 });
  };

  /**
   * Down and Up choose, Enter accepts a chosen one, Escape closes. Tab puts the chosen one in the
   * box, or the first, and then the next each time; Shift+Tab the previous. Both wrap around.
   */
  function key(event: KeyboardEvent<HTMLInputElement>): boolean {
    if (!open || event.nativeEvent.isComposing) return false;
    const taken = () => {
      event.preventDefault();
      return true;
    };
    switch (event.key) {
      case "ArrowDown":
        choose((active + 1) % items.length);
        return taken();
      case "ArrowUp":
        choose(active <= 0 ? items.length - 1 : active - 1);
        return taken();
      case "Tab":
        if (event.shiftKey) place(active <= 0 ? items.length - 1 : active - 1);
        else place(live?.placed === undefined ? Math.max(active, 0) : (active + 1) % items.length);
        return taken();
      case "Enter":
        // An offered list: until the viewer has chosen one, Enter sends. So does Enter after Tab,
        // as the box already holds the one chosen.
        if (active < 0 || live?.placed !== undefined) {
          setTyping(null);
          return false;
        }
        accept(active);
        return taken();
      case "Escape":
        setTyping(null);
        return taken();
      default:
        return false;
    }
  }

  const input = {
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": open,
    "aria-controls": open ? listId : undefined,
    "aria-activedescendant": open && active >= 0 ? optionId(active) : undefined,
    // The cursor moved off the word.
    onSelect: (event: SyntheticEvent<HTMLInputElement>) => {
      const { value, selectionStart, selectionEnd } = event.currentTarget;
      setTyping((now) => {
        // The box does not show the text Tab put in yet (React reports a selection on the same
        // key), so this cursor is the old text's.
        if (!now || value !== now.text) return now;
        return selectionStart === (now.placed ?? now.trigger.end) && selectionEnd === selectionStart
          ? now
          : null;
      });
    },
    onBlur: (_event: FocusEvent<HTMLInputElement>) => setTyping(null),
  } as const;

  const list = (
    <>
      {open && (
        <div id={listId} role="listbox" aria-label="Suggestions" className="chat-suggest">
          {items.map((item, index) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the box is the combobox and takes the keys.
            // biome-ignore lint/a11y/useFocusableInteractive: the focus stays in the box; the list is followed with aria-activedescendant.
            <div
              key={item.insert}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              aria-label={item.hint ? `${item.label} ${item.hint}` : item.label}
              className="chat-suggestion"
              // The box keeps the focus.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => accept(index)}
            >
              <Shown item={item} />
            </div>
          ))}
        </div>
      )}
      <span className="sr" aria-live="polite">
        {open ? `${items.length} suggestions` : ""}
      </span>
    </>
  );

  return { input, typed, key, list };
}

function Shown({ item }: { item: Suggestion }) {
  if (item.emote) {
    return (
      <>
        <ChatEmote emote={item.emote} />
        <span aria-hidden="true">{item.label}</span>
      </>
    );
  }
  return (
    <>
      <span aria-hidden="true">{item.label}</span>
      {item.hint && (
        <span className="chat-suggestion-hint" aria-hidden="true">
          {item.hint}
        </span>
      )}
    </>
  );
}
