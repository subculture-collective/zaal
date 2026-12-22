// The desk's activity log: the words for each entry chat:activity returns. No framework here, so
// node:test covers it.

/** One entry, as control/chat keeps it: who did what, and when. */
export interface Entry {
  seq: number;
  type: string;
  at_ms: number;
  moderator: string;
  user?: string;
  note?: string;
  phrase?: string;
  affected?: number;
  users?: number;
  terms_added?: number;
  until_ms?: number;
  slow_seconds?: number;
  delay_seconds?: number;
  hold_links?: boolean;
  followers_only?: boolean;
  emote_only?: boolean;
  rule_id?: string;
  changes?: { field: string; old: string; new: string }[];
}

export const filters = {
  channel: "Title and category",
  moderation: "Moderation",
  roles: "Roles",
  points: "Polls and points",
  giveaways: "Giveaways",
};
export type Filter = keyof typeof filters;

const fields: Record<string, string> = { mature: "the mature flag" };
const value = (field: string, text: string) =>
  field === "mature" ? (text === "true" ? "on" : "off") : text ? `“${text}”` : "nothing";

const span = (seconds: number) => {
  const [size, unit] =
    seconds >= 86400
      ? [86400, "day"]
      : seconds >= 3600
        ? [3600, "hour"]
        : seconds >= 60
          ? [60, "minute"]
          : [1, "second"];
  const count = Math.round(seconds / size);
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
};
const turned = (on: boolean | undefined, what: string) => `turned ${what} ${on ? "on" : "off"}`;

/** What the entry's actor did, to follow their name. */
function deed(e: Entry): string {
  const user = e.user || "a viewer";
  const points = () => `${e.affected ?? 0} point${e.affected === 1 ? "" : "s"}`;
  switch (e.type) {
    case "channel_info":
      return (e.changes ?? [])
        .map(
          (c) =>
            `changed ${fields[c.field] ?? c.field} from ${value(c.field, c.old)} to ${value(c.field, c.new)}`,
        )
        .join(", and ");
    case "delete":
      return `deleted a message from ${user}`;
    case "timeout":
      return e.until_ms
        ? `timed out ${user} for ${span((e.until_ms - e.at_ms) / 1000)}`
        : `timed out ${user}`;
    case "ban":
      return `banned ${user}`;
    case "unban":
      return `unbanned ${user}`;
    case "warn":
      return `warned ${user}`;
    case "ack":
      return "acknowledged a warning";
    case "note":
      return `added a note about ${user}: ${e.note ?? ""}`;
    case "appeal":
      return `answered ${user}'s ban appeal`;
    case "slow":
      return e.slow_seconds ? `set slow mode to ${span(e.slow_seconds)}` : "turned slow mode off";
    case "delay":
      return e.delay_seconds
        ? `set the chat delay to ${span(e.delay_seconds)}`
        : "turned the chat delay off";
    case "links":
      return turned(e.hold_links, "link holding");
    case "followers":
      return turned(e.followers_only, "followers-only chat");
    case "emoteonly":
      return turned(e.emote_only, "emote-only chat");
    case "clear":
      return "cleared chat";
    case "hold":
      return `held a message from ${user}`;
    case "approve":
      return `approved a held message from ${user}`;
    case "reject":
      return `rejected a held message from ${user}`;
    case "nuke":
      return `removed recent messages matching “${e.phrase ?? ""}”`;
    case "raidmode":
      return turned(!!e.until_ms, "raid mode");
    case "screening":
      return e.terms_added
        ? `changed the screening rules and added ${e.terms_added} term${e.terms_added === 1 ? "" : "s"}`
        : "changed the screening rules";
    case "grant":
      return `made ${user} a moderator`;
    case "remove":
      return `removed ${user} as a moderator`;
    case "vip":
      return `made ${user} a VIP`;
    case "unvip":
      return `removed ${user} as a VIP`;
    case "deck_grant":
      return `set ${user}'s deck permissions`;
    case "deck_remove":
      return `removed ${user} as a deck helper`;
    case "poll":
      return `started the poll “${e.note ?? ""}”`;
    case "points_grant":
      return `granted ${points()} to ${user}`;
    case "points_remove":
      return `removed ${points()} from ${user}`;
    case "points_reset":
      return `reset the point balances of ${e.users ?? 0} viewers`;
    case "giveaway":
      return "ran a giveaway step";
    case "giveawayReroll":
      return "drew a giveaway again";
    case "mix":
      return `changed the mix: ${e.phrase ?? ""}`;
    case "removeSuggestion":
      return "removed a suggestion";
    case "clip_reject":
      return `rejected a clip from ${user}`;
    case "clip_skip":
      return `skipped a clip from ${user}`;
    case "deck_approve":
      return "approved a deck link";
    case "deck_reject":
      return "rejected a deck link";
    case "deck_question_approve":
      return "approved a viewer question";
    case "deck_question_show":
      return "put a viewer question on screen";
    case "deck_question_hide":
      return "took a viewer question off screen";
    case "deck_question_answered":
      return "marked a viewer question answered";
    case "deck_ai_grant":
      return "allowed AI summaries";
    case "deck_ai_revoke":
      return "withdrew AI summaries";
    case "deck_ai_budget":
      return "changed the AI summary limits";
    default:
      return e.type;
  }
}

export const sentence = (e: Entry): string => `${e.moderator} ${deed(e)}`;

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** How long before now the time was, such as "3 minutes ago". */
export function ago(atMS: number, now: number): string {
  const seconds = Math.min(0, Math.round((atMS - now) / 1000));
  for (const [unit, size] of [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ] as const) {
    if (-seconds >= size) return relative.format(Math.trunc(seconds / size), unit);
  }
  return relative.format(seconds, "second");
}
