// The channel modes a moderator sets from the chat settings menu. No DOM, so it runs under
// `node --test`.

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
