// Completing what the viewer is typing in the send box: `@` and a name, `:` and an emoji, a
// bare word that starts a channel emote, or a slash command and the name it takes. No DOM, so it
// runs under `node --test`; the React box in src/components/ChatSuggest.tsx only renders it.
import type { Emote } from "../src/emotes.ts";
import { type Command, USER_COMMANDS } from "./commands.ts";
import type { EmojiGroup } from "./emoji.ts";
import type { Spacing } from "./insert.ts";
import { searchEmoji, searchEmotes } from "./search.ts";
import type { HiddenUser } from "./settings.ts";

/** The word the cursor is at the end of, and what it asks for. */
export interface Trigger {
  /** "user" is a name with no `@`, after a command that takes one. */
  kind: "name" | "emoji" | "emote" | "command" | "user";
  /** What follows the `@`, `:` or `/`, or the whole bare word. */
  query: string;
  /** Where the word begins, at the `@` or `:`, and where it ends: the cursor. */
  start: number;
  end: number;
}

// As in tokens.ts: a mention is `@` and a name that no letter, digit, `_` or `@` comes before.
// A shortcode is `:` and 2 or more of its characters, after anything but a letter, a digit or
// another colon, so "https:" and "10:30" ask for nothing. A bare word is 2 to 25 letters and
// digits, as an emote's code is, after a space or the start only: a word of a link or of
// "e.g." asks for nothing.
const NAME = /(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_]{0,32})$/u;
const SHORTCODE = /(?<![\p{L}\p{N}:])(:([A-Za-z0-9_+-]{2,}))$/u;
const WORD = /(?<![^\s])([A-Za-z0-9]{2,25})$/;
// A command is `/` and letters at the very start; a name follows one of the user commands.
const COMMAND = /^\/([A-Za-z]*)$/;
const USER = new RegExp(`^\\/(?:${USER_COMMANDS.join("|")})\\s+([\\p{L}\\p{N}_]{0,32})$`, "iu");

/** What the text before `caret` asks to complete, or null; null too inside a word. */
export function triggerAt(text: string, caret: number): Trigger | null {
  // Only at the end of a word: completing would leave the rest of it behind.
  if (/^[\p{L}\p{N}_]/u.test(text.slice(caret))) return null;
  const head = text.slice(0, caret);
  const command = COMMAND.exec(head);
  if (command) return { kind: "command", query: command[1], start: 0, end: caret };
  const user = USER.exec(head);
  if (user) return { kind: "user", query: user[1], start: caret - user[1].length, end: caret };
  const name = NAME.exec(head);
  if (name) return { kind: "name", query: name[1], start: name.index, end: caret };
  const code = SHORTCODE.exec(head);
  if (code) return { kind: "emoji", query: code[2], start: code.index, end: caret };
  const word = WORD.exec(head);
  if (word) return { kind: "emote", query: word[1], start: word.index, end: caret };
  return null;
}

/**
 * The names of those who spoke in the log, the latest speaker first, without the viewer and the
 * users the viewer hid, by account or by name.
 */
export function recentChatters(
  lines: readonly { user: string; userId?: string }[],
  viewer: string | null,
  hidden: readonly HiddenUser[] = [],
  limit = 200,
): string[] {
  const seen = new Set<string>(viewer ? [viewer.toLowerCase()] : []);
  for (const user of hidden) seen.add(user.name.toLowerCase());
  const hiddenIds = new Set(hidden.map((user) => user.id));
  const names: string[] = [];
  for (let i = lines.length - 1; i >= 0 && names.length < limit; i--) {
    const key = lines[i].user.toLowerCase();
    const id = lines[i].userId;
    // A line with no sender marks a gap, or says chat was cleared.
    if (!key || seen.has(key) || (id && hiddenIds.has(id))) continue;
    seen.add(key);
    names.push(lines[i].user);
  }
  return names;
}

export interface Suggestion {
  /** What goes in the box in place of the word. */
  insert: string;
  /** What the list shows. */
  label: string;
  /** The shortcode of an emoji, shown beside it. */
  hint?: string;
  /** An emote is shown as its image. */
  emote?: Emote;
}

/** What may be suggested: those who spoke (latest first), the emotes, the emoji and commands. */
export interface Sources {
  chatters: readonly string[];
  /** The commands this viewer may use. */
  commands?: readonly Command[];
  emotes?: ReadonlyMap<string, Emote>;
  emoji?: readonly EmojiGroup[];
}

/** The most suggestions a list holds. */
export const LIST_SIZE = 6;

export function suggest(trigger: Trigger, sources: Sources): Suggestion[] {
  const query = trigger.query.toLowerCase();
  if (trigger.kind === "name" || trigger.kind === "user") {
    const at = trigger.kind === "name" ? "@" : "";
    return sources.chatters
      .filter((name) => name.toLowerCase().startsWith(query))
      .slice(0, LIST_SIZE)
      .map((name) => ({ insert: `${at}${name}`, label: `${at}${name}` }));
  }
  if (trigger.kind === "command") {
    return (sources.commands ?? [])
      .filter((command) => command.name.startsWith(query))
      .slice(0, LIST_SIZE)
      .map(({ name, args }) => ({
        insert: `/${name}`,
        label: `/${name}`,
        hint: args || undefined,
      }));
  }
  if (trigger.kind === "emoji") {
    const all = sources.emoji?.flatMap((group) => group.emoji) ?? [];
    return searchEmoji(query, all, LIST_SIZE).map(([emoji, , codes]) => ({
      insert: emoji,
      label: emoji,
      hint: `:${codes[0]}:`,
    }));
  }
  // A bare word completes only the start of a code.
  return searchEmotes(query, sources.emotes?.values() ?? [])
    .filter((emote) => emote.code.toLowerCase().startsWith(query))
    .slice(0, LIST_SIZE)
    .map((emote) => ({ insert: emote.code, label: emote.code, emote }));
}

/** How a completion goes in: in place of the word, and a space after it to go on typing. */
export const completionSpacing: Spacing = { trail: true };
