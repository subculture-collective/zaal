import type { ChannelEvent } from "./channel-events.ts";

export function alertLimit(value: string | null) {
  return value && /^[1-5]$/.test(value) ? Number(value) : 2;
}

export function alertQueue(limit: number, show: (label: string, done: () => void) => void) {
  const seen = new Set<string>();
  const waiting: string[] = [];
  let active = 0;
  function drain() {
    while (active < limit && waiting.length) {
      const label = waiting.shift();
      if (!label) break;
      active++;
      show(label, () => {
        active--;
        drain();
      });
    }
  }
  return (event: ChannelEvent) => {
    if (
      event.type !== "follow" &&
      event.type !== "clip" &&
      event.type !== "redemption" &&
      event.type !== "raid.in"
    )
      return;
    if (seen.has(event.id)) return;
    seen.add(event.id);
    if (seen.size > 256) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    if (waiting.length === 32) waiting.shift();
    waiting.push(
      event.type === "redemption"
        ? event.value || "New redemption"
        : event.type === "raid.in"
          ? event.value || "Incoming raid"
          : event.type === "clip"
            ? "New clip"
            : `${event.value || "Someone"} followed`,
    );
    drain();
  };
}
