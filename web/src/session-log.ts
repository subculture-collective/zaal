// The moderator actions a desk has seen since it opened: what the channel published, the replies
// to its own calls and the history of anyone opened. Streamers cannot read the audit log, so
// this stands in for it on the desk (components/DeskModeration.tsx).

import type { Action } from "./moderation.ts";

/** How many actions the desk keeps on screen. */
export const LOG_SIZE = 200;

/** The kinds the log filters by. Approvals and the rest show only under "All actions". */
export const LOG_FILTERS = [
  { id: "all", label: "All actions", types: undefined },
  { id: "deletes", label: "Deletes", types: ["delete", "nuke", "clear"] },
  { id: "timeouts", label: "Timeouts", types: ["timeout"] },
  { id: "bans", label: "Bans and unbans", types: ["ban", "unban"] },
  {
    id: "modes",
    label: "Mode changes",
    types: ["slow", "links", "followers", "emoteonly", "delay", "raidmode"],
  },
  { id: "warns", label: "Warnings", types: ["warn", "ack"] },
] as const;

export type LogFilter = (typeof LOG_FILTERS)[number]["id"];

export function filterLog(log: readonly Action[], filter: LogFilter): readonly Action[] {
  const types: readonly string[] | undefined = LOG_FILTERS.find((f) => f.id === filter)?.types;
  return types ? log.filter((action) => types.includes(action.type)) : log;
}

// The channel also publishes polls, giveaways and the like, which are no one's moderation.
const moderation = new Set<string>([
  ...LOG_FILTERS.flatMap((filter) => filter.types ?? []),
  "approve",
  "reject",
]);

// One action reaches the desk more than once: published, as the reply to its call and in a
// user's history. The service stamps a mode change twice, a moment apart.
const SAME_ACTION_MS = 5000;
const settings = [
  "type",
  "id",
  "user_id",
  "slow_seconds",
  "hold_links",
  "followers_only",
  "followers_seconds",
  "emote_only",
  "delay_seconds",
] as const;

function same(a: Action, b: Action): boolean {
  return (
    Math.abs(a.at_ms - b.at_ms) < SAME_ACTION_MS && settings.every((field) => a[field] === b[field])
  );
}

/**
 * The log with these actions added, newest first. A copy of one already there only fills in
 * what was missing, such as who did it.
 */
export function addToLog(log: readonly Action[], incoming: readonly Action[]): Action[] {
  const next = [...log];
  for (const action of incoming) {
    if (!moderation.has(action.type)) continue;
    const added = { ...action, moderator: action.moderator || action.by || "" };
    const at = next.findIndex((other) => same(other, added));
    if (at < 0) {
      next.push(added);
      continue;
    }
    const kept = next[at];
    next[at] = {
      ...kept,
      moderator: kept.moderator || added.moderator,
      user: kept.user || added.user,
    };
  }
  return next.sort((a, b) => b.at_ms - a.at_ms).slice(0, LOG_SIZE);
}
