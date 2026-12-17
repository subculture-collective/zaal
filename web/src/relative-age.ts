const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

/** Age of an ISO timestamp, optionally measured from the end of a broadcast. */
export function relativeAge(
  startedAt: string | null | undefined,
  now: number,
  durationMs = 0,
): string | undefined {
  const ms = now - (Date.parse(startedAt ?? "") + durationMs);
  if (!Number.isFinite(ms)) return undefined;
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) return plural(Math.floor(ms / MINUTE), "minute");
  if (ms < DAY) return plural(Math.floor(ms / HOUR), "hour");
  const days = Math.floor(ms / DAY);
  if (days < 2) return "yesterday";
  if (days < 30) return plural(days, "day");
  if (days < 365) return plural(Math.floor(days / 30), "month");
  return plural(Math.floor(days / 365), "year");
}
