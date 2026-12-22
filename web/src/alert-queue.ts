import {
  type AlertKind,
  type AlertLook,
  type AlertSettings,
  defaultAlerts,
  fillAlert,
  pickAlert,
} from "./alert-settings.ts";
import type { ChannelEvent } from "./channel-events.ts";

export function alertLimit(value: string | null) {
  return value && /^[1-5]$/.test(value) ? Number(value) : 2;
}

/** The alert an event makes, with its built-in wording and what a template can name. */
function alertOf(event: ChannelEvent) {
  const { value = "", name = "", amount = "" } = event;
  const alert = (kind: AlertKind, label: string, who = name, howMany = amount) => ({
    kind,
    label,
    name: who,
    amount: howMany,
  });
  switch (event.type) {
    case "follow":
      return alert("follow", `${value || "Someone"} followed`, value || "Someone");
    case "raid.in":
      return alert("raid", value || "Incoming raid", name || "Someone");
    case "redemption": {
      // The value is "<name> redeemed <reward>", and a name has no spaces.
      const redeemer = value.includes(" redeemed ") ? value.split(" ")[0] : "Someone";
      return alert("redemption", value || "New redemption", redeemer);
    }
    case "clip":
      return alert("clip", "New clip");
    case "poll.result":
      return alert(
        "poll",
        `${name} won the poll with ${amount} ${amount === "1" ? "vote" : "votes"}`,
      );
    case "goal.reached":
      return alert("goal", value ? `Goal of ${value} reached` : "Goal reached", name, value);
  }
}

/** The words an event's alert shows with this message, or with none the built-in wording. */
export function alertText(event: ChannelEvent, message: string) {
  const alert = alertOf(event);
  if (!alert) return "";
  return message ? fillAlert(message, alert.name, alert.amount) : alert.label;
}

export function alertQueue(
  limit: number,
  show: (label: string, done: () => void, seconds: number, look: AlertLook) => void,
  settings: () => AlertSettings = () => defaultAlerts,
  random = Math.random,
) {
  const seen = new Set<string>();
  const waiting: { label: string; look: AlertLook }[] = [];
  let active = 0;
  function drain() {
    while (active < limit && waiting.length) {
      const next = waiting.shift();
      if (!next) break;
      active++;
      show(
        next.label,
        () => {
          active--;
          drain();
        },
        next.look.seconds,
        next.look,
      );
    }
  }
  return (event: ChannelEvent) => {
    const alert = alertOf(event);
    if (!alert) return;
    const setting = settings()[alert.kind];
    if (!setting.enabled || seen.has(event.id)) return;
    seen.add(event.id);
    if (seen.size > 256) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    if (waiting.length === 32) waiting.shift();
    const look = pickAlert(setting, alert.amount, random);
    waiting.push({ label: alertText(event, look.message), look });
    drain();
  };
}
