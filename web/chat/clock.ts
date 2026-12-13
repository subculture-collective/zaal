// The time on a chat row, in the hour cycle the viewer chose. No DOM, so it runs under
// `node --test`. A formatter is made once per cycle, as a busy log draws many rows.
import type { Clock } from "./settings.ts";

const formatters = new Map<Clock, Intl.DateTimeFormat>();

function formatter(clock: Clock): Intl.DateTimeFormat {
  let found = formatters.get(clock);
  if (!found) {
    // "h23" and "h12", not `hour12`, so that midnight reads 00:00 and 12:00 AM, never 24:00.
    const hourCycle = clock === "auto" ? undefined : clock === "24" ? "h23" : "h12";
    found = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      hourCycle,
    });
    formatters.set(clock, found);
  }
  return found;
}

/** The local time of `ms` (Unix milliseconds), such as "6:53:20 PM" or "18:53:20". */
export function formatTime(ms: number, clock: Clock): string {
  return formatter(clock).format(ms);
}

/** The cycle the browser's locale uses, for naming what "auto" means. */
export function localClock(): "12" | "24" {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12
    ? "12"
    : "24";
}

/** What the viewer sees as the cycle: the chosen one, or the locale's for "auto". */
export function clockHours(clock: Clock): "12" | "24" {
  return clock === "auto" ? localClock() : clock;
}
