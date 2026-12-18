// Slash commands in the send box: `/help` for everyone, and the moderators' actions that the
// chat column and the settings menu also offer. No DOM, so it runs under `node --test`.
import type { StartPoll } from "../src/polls.ts";
import { MAX_FOLLOWER_SECONDS, parseFollowerAge } from "./modes.ts";

export interface Command {
  name: string;
  /** What follows the name, as `/help` shows it. */
  args: string;
  help: string;
  moderator: boolean;
}

export const COMMANDS: readonly Command[] = [
  { name: "help", args: "", help: "List the commands you can use.", moderator: false },
  {
    name: "poll",
    args: "<seconds> [points] | question | choice | choice",
    help: "Start a poll with 2–5 choices. Omit points to disable extra votes.",
    moderator: true,
  },
  {
    name: "timeout",
    args: "<name> [seconds]",
    help: "Stop a user sending, for 10 minutes unless you give the seconds.",
    moderator: true,
  },
  {
    name: "warn",
    args: "<name> <reason>",
    help: "Require a viewer to acknowledge a private warning.",
    moderator: true,
  },
  { name: "ban", args: "<name>", help: "Ban a user from this channel.", moderator: true },
  { name: "unban", args: "<name>", help: "Lift a user's ban or time-out.", moderator: true },
  {
    name: "slow",
    args: "<seconds>|off",
    help: "Make everyone but moderators wait between messages.",
    moderator: true,
  },
  {
    name: "links",
    args: "on|off",
    help: "Hold messages with links for a moderator, or stop.",
    moderator: true,
  },
  {
    name: "emoteonly",
    args: "",
    help: "Let messages hold only emotes and emoji.",
    moderator: true,
  },
  {
    name: "emoteonlyoff",
    args: "",
    help: "Let messages hold words again.",
    moderator: true,
  },
  {
    name: "followers",
    args: "[10m|1h|1d|1w|1mo]|off",
    help: "Let only followers chat, if you like only those who followed that long ago.",
    moderator: true,
  },
  {
    name: "raidmode",
    args: "[on|off]",
    help: "Protect chat from a flood of new accounts.",
    moderator: true,
  },
  {
    name: "predict",
    args: "<seconds> <limit> <question> | <A> | <B>",
    help: "Open a points prediction.",
    moderator: true,
  },
  { name: "clear", args: "", help: "Clear chat for everyone.", moderator: true },
];

/** The commands a viewer may use. */
export function commandsFor(moderator: boolean): Command[] {
  return COMMANDS.filter((command) => moderator || !command.moderator);
}

/** The commands whose first argument is a user's name. */
export const USER_COMMANDS = ["timeout", "ban", "unban", "warn"] as const;

/** The time-out `/timeout` gives without seconds, as on Twitch. */
export const DEFAULT_TIMEOUT_SECONDS = 600;

export type Parsed =
  | { kind: "poll"; poll: StartPoll }
  | { kind: "help"; commands: Command[] }
  | {
      kind: "user";
      method: (typeof USER_COMMANDS)[number];
      name: string;
      seconds?: number;
      reason?: string;
    }
  | { kind: "slow"; seconds: number }
  | { kind: "links"; hold: boolean }
  | { kind: "followers"; on: boolean; seconds: number }
  | { kind: "emoteonly"; on: boolean }
  | { kind: "raidmode"; on: boolean }
  | { kind: "clear" }
  | { kind: "error"; text: string };

/**
 * What the box's text asks for, or null when it is a message to send. A command is `/` and a
 * word at the start, so "/r/zaal" and "/ hi" are messages, and "/shrug" is an unknown command.
 */
export function parseCommand(text: string, moderator: boolean): Parsed | null {
  const match = /^\/([A-Za-z]+)(?=\s|$)(.*)$/s.exec(text.trim());
  if (!match) return null;
  const name = match[1].toLowerCase();
  const args = match[2].split(/\s+/).filter(Boolean);
  const command = COMMANDS.find((other) => other.name === name);
  if (!command) {
    return { kind: "error", text: `/${name} is not a command. Type /help for the list.` };
  }
  if (command.moderator && !moderator) {
    return { kind: "error", text: `Only moderators can use /${name}.` };
  }
  const usage: Parsed = { kind: "error", text: `Use it as /${name} ${command.args}`.trimEnd() };
  const whole = (word: string) => /^\d+$/.test(word);
  const [first, second] = args;
  if (name === "poll") {
    const [options, question, ...choices] = match[2].split("|").map((part) => part.trim());
    const [duration, price = "0", trailing] = options.split(/\s+/);
    const seconds = Number(duration);
    if (
      trailing ||
      !whole(duration) ||
      !whole(price) ||
      seconds < 5 ||
      seconds > 3600 ||
      !question ||
      choices.length < 2 ||
      choices.length > 5 ||
      choices.some((c) => !c)
    )
      return usage;
    return { kind: "poll", poll: { seconds, cost: Number(price), question, choices } };
  }
  if (name === "help") return { kind: "help", commands: commandsFor(moderator) };
  if (name === "raidmode") {
    const mode = first?.toLowerCase() ?? "on";
    return args.length <= 1 && (mode === "on" || mode === "off")
      ? { kind: "raidmode", on: mode === "on" }
      : usage;
  }
  // Pass through normal chat admission so only accepted commands reach controld.
  if (name === "predict")
    return /^\d+ +\d+ +[^|]+\|[^|]+\|.+$/.test(match[2].trim()) ? null : usage;
  if (name === "clear") return args.length === 0 ? { kind: "clear" } : usage;
  if (name === "warn")
    return second && bare(first)
      ? { kind: "user", method: name, name: bare(first), reason: args.slice(1).join(" ") }
      : usage;
  if (name === "timeout") {
    if (!first || args.length > 2 || (second !== undefined && !whole(second))) return usage;
    const seconds = second === undefined ? DEFAULT_TIMEOUT_SECONDS : Number(second);
    return seconds > 0 ? { kind: "user", method: name, name: bare(first), seconds } : usage;
  }
  if (name === "ban" || name === "unban") {
    return args.length === 1 ? { kind: "user", method: name, name: bare(first) } : usage;
  }
  if (name === "emoteonly" || name === "emoteonlyoff") {
    return args.length === 0 ? { kind: "emoteonly", on: name === "emoteonly" } : usage;
  }
  if (name === "followers") {
    if (args.length === 0) return { kind: "followers", on: true, seconds: 0 };
    if (args.length > 1) return usage;
    if (first.toLowerCase() === "off") return { kind: "followers", on: false, seconds: 0 };
    const seconds = parseFollowerAge(first);
    if (seconds === null) return usage;
    if (seconds > MAX_FOLLOWER_SECONDS) {
      return { kind: "error", text: "Followers-only chat asks for 3 months at most." };
    }
    return { kind: "followers", on: true, seconds };
  }
  if (args.length !== 1) return usage;
  const value = first.toLowerCase();
  if (name === "slow") {
    if (value === "off") return { kind: "slow", seconds: 0 };
    return whole(value) ? { kind: "slow", seconds: Number(value) } : usage;
  }
  return value === "on" || value === "off" ? { kind: "links", hold: value === "on" } : usage;
}

/** A name as typed, without the `@` a mention would have. */
function bare(name: string): string {
  return name.replace(/^@/, "");
}
