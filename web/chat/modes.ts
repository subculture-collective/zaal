// The channel modes a moderator sets from the chat settings menu. No DOM, so it runs under
// `node --test`.

/** The chat delays the chat service takes, in seconds; 0 is off. */
export const DELAY_MODES = [0, 2, 4, 6];

/** Where moderators read a channel's messages that are still waiting out the chat delay. */
export const modsChannel = (channel: string) => channel.replace(/^chat:/, "mods:");

/** The slow mode lengths the menu offers, in seconds; 0 is off. */
export const SLOW_MODES = [0, 5, 10, 30, 60, 120, 300];

/**
 * The lengths to list when slow mode is now `current`: the menu's, and `current` in its place
 * if the moderation page set another.
 */
export function slowChoices(current: number): number[] {
  if (SLOW_MODES.includes(current)) return SLOW_MODES;
  return [...SLOW_MODES, current].sort((a, b) => a - b);
}

/** "Off", "30 s", "2 min" or "90 s". */
export function slowLabel(seconds: number): string {
  if (seconds <= 0) return "Off";
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

/**
 * How long followers-only chat can ask viewers to have followed, in seconds, as the menu offers
 * them; 0 is any follower. The chat service takes up to 90 days.
 */
export const FOLLOWER_MODES = [0, 600, 1800, 3600, 86_400, 604_800, 2_592_000, 7_776_000];

/** The most the chat service takes, 90 days. */
export const MAX_FOLLOWER_SECONDS = 7_776_000;

/** The lengths to list when followers-only chat asks for `current` seconds. */
export function followerChoices(current: number): number[] {
  if (current < 0 || FOLLOWER_MODES.includes(current)) return FOLLOWER_MODES;
  return [...FOLLOWER_MODES, current].sort((a, b) => a - b);
}

// Months are 30 days, as on Twitch.
const UNITS: [seconds: number, name: string][] = [
  [2_592_000, "month"],
  [604_800, "week"],
  [86_400, "day"],
  [3600, "hour"],
  [60, "minute"],
  [1, "second"],
];

/** "Any follower", "10 minutes", "1 week" or "3 months": how long a viewer must have followed. */
export function followerLabel(seconds: number): string {
  if (seconds <= 0) return "Any follower";
  const [size, name] = UNITS.find(([unit]) => seconds % unit === 0) ?? [1, "second"];
  const count = seconds / size;
  return `${count} ${name}${count === 1 ? "" : "s"}`;
}

/**
 * A follow age as typed after /followers: "10m", "1h", "2d", "1w", "3mo", or seconds alone;
 * null if it is not one.
 */
export function parseFollowerAge(text: string): number | null {
  const match = /^(\d+)(s|m|h|d|w|mo)?$/.exec(text.toLowerCase());
  if (!match) return null;
  const size = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800, mo: 2_592_000 }[match[2] ?? "s"];
  return Number(match[1]) * (size ?? 1);
}
