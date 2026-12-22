// A channel's moderation settings as the desk and the moderation console show them: three cards,
// three presets and what Default means. Nothing here is stored: Default, Custom and the matching
// preset are worked out from the values the chat service and controld already keep. No framework
// here, so node:test covers it.
import { followerLabel, slowLabel } from "../chat/modes.ts";

export type Action = "" | "log" | "hold" | "delete" | "timeout";
export type VerifiedWho = "" | "all" | "new" | "first";
export type Accept = "all" | "following" | "none";

export const ACTIONS: Record<Action, string> = {
  "": "Off",
  log: "Log only",
  hold: "Hold for review",
  delete: "Delete",
  timeout: "Time out",
};
export const VERIFIED: Record<VerifiedWho, string> = {
  "": "Nobody",
  all: "Every chatter",
  new: "Accounts younger than the age below",
  first: "Anyone sending their first message here",
};
export const ACCEPTS: Record<Accept, string> = {
  all: "Everyone",
  following: "Channels I follow",
  none: "Nobody",
};

/** `followers` when followers-only chat is off; 0 lets any follower chat. */
export const FOLLOWERS_OFF = -1;
/** How long raid mode lasts when the saved rules say 0 or nothing. */
const RAID_SECONDS = 600;

/**
 * Every setting that a preset or Set to default may change. The streamer's own lists (blocked and
 * permitted terms) are not here, so neither can touch them.
 */
export interface Values {
  followers: number;
  verified: VerifiedWho;
  verifiedDays: number;
  slow: number;
  emoteOnly: boolean;
  holdLinks: boolean;
  blocked: Action;
  links: Action;
  capitals: Action;
  rate: Action;
  rateMax: number;
  repeats: Action;
  repeatsMax: number;
  mentions: Action;
  mentionsMax: number;
  raidThreshold: number;
  raidSeconds: number;
  delay: number;
  raidAccept: Accept;
}

/** The streamer's lists, one term per line. */
export interface Lists {
  terms: string;
  permitted: string;
}

/** What a channel has before anyone changes a setting, as the chat service and controld read it. */
export const DEFAULTS: Values = {
  followers: FOLLOWERS_OFF,
  verified: "",
  verifiedDays: 7,
  slow: 0,
  emoteOnly: false,
  holdLinks: false,
  blocked: "",
  links: "",
  capitals: "",
  rate: "",
  rateMax: 5,
  repeats: "",
  repeatsMax: 5,
  mentions: "",
  mentionsMax: 5,
  raidThreshold: 0,
  raidSeconds: RAID_SECONDS,
  delay: 0,
  raidAccept: "all",
};

export type PresetId = "relaxed" | "default" | "strict";

export const PRESETS: Record<PresetId, { label: string; about: string; values: Values }> = {
  relaxed: {
    label: "Relaxed",
    about:
      "Stops nobody. Blocked terms and links are only logged, and raid mode lasts five minutes.",
    values: { ...DEFAULTS, blocked: "log", links: "log", raidSeconds: 300 },
  },
  default: {
    label: "Default",
    about: "What a new channel has: every limit and filter off.",
    values: DEFAULTS,
  },
  strict: {
    label: "Strict",
    about: "Followers, slow mode, filters and spam limits on, for a chat under pressure.",
    values: {
      ...DEFAULTS,
      followers: 600,
      verified: "new",
      slow: 10,
      blocked: "delete",
      links: "delete",
      capitals: "delete",
      rate: "delete",
      repeats: "delete",
      repeatsMax: 2,
      mentions: "delete",
      mentionsMax: 4,
      raidThreshold: 20,
      raidSeconds: 1800,
      delay: 4,
      raidAccept: "following",
    },
  },
};

export type CardId = "who" | "filtering" | "protection";

export const CARDS: Record<CardId, string> = {
  who: "Who can chat",
  filtering: "Message filtering",
  protection: "Channel protection",
};

interface Setting {
  card: CardId;
  label: string;
  keys: readonly (keyof Values)[];
  /** The value in words. Two values that do the same thing read the same. */
  show(values: Values): string;
}

const onOff = (on: boolean) => (on ? "On" : "Off");
const limit = (action: Action, max: number) => (action ? `Over ${max}: ${ACTIONS[action]}` : "Off");

/** One row per setting, each on exactly one card. */
export const SETTINGS: readonly Setting[] = [
  {
    card: "who",
    label: "Followers-only",
    keys: ["followers"],
    show: (v) => (v.followers === FOLLOWERS_OFF ? "Off" : followerLabel(v.followers)),
  },
  {
    card: "who",
    label: "Confirmed email",
    keys: ["verified", "verifiedDays"],
    show: (v) =>
      v.verified === "new" ? `Accounts under ${v.verifiedDays} days old` : VERIFIED[v.verified],
  },
  { card: "who", label: "Slow mode", keys: ["slow"], show: (v) => slowLabel(v.slow) },
  {
    card: "filtering",
    label: "Emote-only chat",
    keys: ["emoteOnly"],
    show: (v) => onOff(v.emoteOnly),
  },
  {
    card: "filtering",
    label: "Hold links for review",
    keys: ["holdLinks"],
    show: (v) => onOff(v.holdLinks),
  },
  { card: "filtering", label: "Blocked terms", keys: ["blocked"], show: (v) => ACTIONS[v.blocked] },
  { card: "filtering", label: "Links", keys: ["links"], show: (v) => ACTIONS[v.links] },
  { card: "filtering", label: "Capitals", keys: ["capitals"], show: (v) => ACTIONS[v.capitals] },
  {
    card: "filtering",
    label: "Messages per 10 seconds",
    keys: ["rate", "rateMax"],
    show: (v) => limit(v.rate, v.rateMax),
  },
  {
    card: "filtering",
    label: "Identical messages per 10 seconds",
    keys: ["repeats", "repeatsMax"],
    show: (v) => limit(v.repeats, v.repeatsMax),
  },
  {
    card: "filtering",
    label: "Mentions per message",
    keys: ["mentions", "mentionsMax"],
    show: (v) => limit(v.mentions, v.mentionsMax),
  },
  {
    card: "protection",
    label: "Automatic raid mode",
    keys: ["raidThreshold"],
    show: (v) =>
      v.raidThreshold ? `Above ${v.raidThreshold} new chatters a minute` : "Off (by hand only)",
  },
  {
    card: "protection",
    label: "Raid mode duration",
    keys: ["raidSeconds"],
    show: (v) => slowLabel(v.raidSeconds),
  },
  { card: "protection", label: "Chat delay", keys: ["delay"], show: (v) => slowLabel(v.delay) },
  {
    card: "protection",
    label: "Accept raids from",
    keys: ["raidAccept"],
    show: (v) => ACCEPTS[v.raidAccept],
  },
];

/** A setting is known only when its values were read: moderators, for one, read no rules. */
const known = (setting: Setting, values: Partial<Values>): values is Values =>
  setting.keys.every((key) => values[key] !== undefined);

export interface Change {
  label: string;
  from: string;
  to: string;
  keys: readonly (keyof Values)[];
}

/** What applying `target` would change among the settings that were read. */
export function changes(current: Partial<Values>, target: Partial<Values>): Change[] {
  return SETTINGS.flatMap((setting) => {
    if (!known(setting, current)) return [];
    const from = setting.show(current);
    const to = setting.show({ ...current, ...target });
    return from === to ? [] : [{ label: setting.label, from, to, keys: setting.keys }];
  });
}

/** The values of one card. */
export function cardValues(card: CardId, values: Partial<Values>): Partial<Values> {
  const keys = SETTINGS.filter((s) => s.card === card).flatMap((s) => s.keys);
  return Object.fromEntries(
    keys.filter((key) => values[key] !== undefined).map((key) => [key, values[key]]),
  );
}

/** Whether a card is as a new channel has it; undefined while nothing on it was read. */
export function cardState(card: CardId, values: Partial<Values>): "Default" | "Custom" | undefined {
  if (!SETTINGS.some((s) => s.card === card && known(s, values))) return undefined;
  return changes(values, cardValues(card, DEFAULTS)).length ? "Custom" : "Default";
}

/** The preset whose values the channel has now, if any. */
export function matchingPreset(values: Partial<Values>): PresetId | undefined {
  // Default first: with only the chat modes readable, Relaxed reads the same.
  const ids: PresetId[] = ["default", "relaxed", "strict"];
  return ids.find((id) => changes(values, PRESETS[id].values).length === 0);
}

const actionWords: Record<Exclude<Action, "">, string> = {
  log: "logged only",
  hold: "held for review",
  delete: "deleted",
  timeout: "timed out",
};

/** One line on what a card does now. */
export function summary(card: CardId, v: Partial<Values>): string {
  const parts: (string | false | undefined)[] = [];
  if (card === "who") {
    if (v.followers !== undefined && v.followers !== FOLLOWERS_OFF)
      parts.push(
        v.followers === 0
          ? "followers only"
          : `followers of ${followerLabel(v.followers).toLowerCase()}`,
      );
    if (v.verified === "all") parts.push("confirmed email");
    if (v.verified === "new") parts.push(`confirmed email under ${v.verifiedDays} days old`);
    if (v.verified === "first") parts.push("confirmed email for a first message");
    parts.push(!!v.slow && `slow mode ${slowLabel(v.slow)}`);
  } else if (card === "filtering") {
    const limits = [v.rate, v.repeats, v.mentions].filter(Boolean).length;
    parts.push(
      v.emoteOnly && "emotes only",
      v.holdLinks && "links held for review",
      v.blocked && `blocked terms ${actionWords[v.blocked]}`,
      v.links && `links ${actionWords[v.links]}`,
      v.capitals && `capitals ${actionWords[v.capitals]}`,
      limits > 0 && `${limits} spam ${limits === 1 ? "limit" : "limits"}`,
    );
  } else {
    parts.push(
      !!v.raidThreshold && `raid mode above ${v.raidThreshold} new chatters a minute`,
      !!v.delay && `chat delay ${slowLabel(v.delay)}`,
      v.raidAccept === "following" && "raids only from channels you follow",
      v.raidAccept === "none" && "no incoming raids",
    );
  }
  const on = parts.filter(Boolean).join(", ");
  if (on) return `${on.charAt(0).toUpperCase()}${on.slice(1)}.`;
  return {
    who: "Anyone signed in can chat, as often as the site allows.",
    filtering: "No channel filters are on.",
    protection: "No automatic protection is on.",
  }[card];
}

/** The screening rules as chat:screening reads and writes them (control/chat/screening.go). */
export interface Rules {
  terms?: string[] | null;
  permitted?: string[] | null;
  blocked?: Action;
  links?: Action;
  capitals?: Action;
  rate?: { max: number; action: Action };
  repeats?: { max: number; action: Action };
  mentions?: { max: number; action: Action };
  raid_threshold?: number;
  raid_seconds?: number;
  verified?: { who: VerifiedWho; days?: number };
}

export function fromRules(rules: Rules): { values: Partial<Values>; lists: Lists } {
  return {
    values: {
      blocked: rules.blocked ?? "",
      links: rules.links ?? "",
      capitals: rules.capitals ?? "",
      rate: rules.rate?.action ?? "",
      rateMax: rules.rate?.max || DEFAULTS.rateMax,
      repeats: rules.repeats?.action ?? "",
      repeatsMax: rules.repeats?.max || DEFAULTS.repeatsMax,
      mentions: rules.mentions?.action ?? "",
      mentionsMax: rules.mentions?.max || DEFAULTS.mentionsMax,
      raidThreshold: rules.raid_threshold ?? 0,
      raidSeconds: rules.raid_seconds || RAID_SECONDS,
      verified: rules.verified?.who ?? "",
      verifiedDays: rules.verified?.days || DEFAULTS.verifiedDays,
    },
    lists: {
      terms: rules.terms?.join("\n") ?? "",
      permitted: rules.permitted?.join("\n") ?? "",
    },
  };
}

const lines = (text: string) =>
  text
    .split("\n")
    .map((term) => term.trim())
    .filter(Boolean);

/** Whether two texts make the same list. */
export const sameList = (a: string, b: string) => lines(a).join("\n") === lines(b).join("\n");

/**
 * The whole rules object to save: what is saved now with `patch` over it. A list changes only
 * when `lists` names it.
 */
export function mergeRules(saved: Rules, patch: Partial<Values>, lists: Partial<Lists>): Rules {
  const v = { ...fromRules(saved).values, ...patch } as Values;
  const spam = (action: Action, max: number) => ({ action, max: action ? max : 0 });
  return {
    terms: lists.terms === undefined ? saved.terms : lines(lists.terms),
    permitted: lists.permitted === undefined ? saved.permitted : lines(lists.permitted),
    blocked: v.blocked,
    links: v.links,
    capitals: v.capitals,
    rate: spam(v.rate, v.rateMax),
    repeats: spam(v.repeats, v.repeatsMax),
    mentions: spam(v.mentions, v.mentionsMax),
    raid_threshold: v.raidThreshold,
    raid_seconds: v.raidSeconds,
    verified:
      v.verified === "new" ? { who: v.verified, days: v.verifiedDays } : { who: v.verified },
  };
}

/** One call that saves something, and the settings it saves. */
export type Step = { labels: string[] } & (
  | { kind: "rules"; patch: Partial<Values>; lists: Partial<Lists> }
  | {
      kind: "mode";
      method: "slow" | "followers" | "emoteonly" | "links" | "delay";
      args: Record<string, unknown>;
    }
  | { kind: "raids"; accept: Accept }
);

const modes = {
  followers: (v: Values) =>
    ({
      method: "followers",
      args: { on: v.followers !== FOLLOWERS_OFF, seconds: Math.max(0, v.followers) },
    }) as const,
  slow: (v: Values) => ({ method: "slow", args: { seconds: v.slow } }) as const,
  emoteOnly: (v: Values) => ({ method: "emoteonly", args: { on: v.emoteOnly } }) as const,
  holdLinks: (v: Values) => ({ method: "links", args: { hold: v.holdLinks } }) as const,
  delay: (v: Values) => ({ method: "delay", args: { seconds: v.delay } }) as const,
};

/**
 * The calls that take the channel from `current` to `target`. Only what differs is sent, as each
 * call is an entry in the audit log. `force` sends a value that reads as already there: raid mode
 * reports followers-only and slow mode on top of what is saved, so what it shows cannot be trusted.
 */
export function plan(
  current: Partial<Values>,
  target: Partial<Values>,
  lists: Partial<Lists> = {},
  force: readonly (keyof Values)[] = [],
): Step[] {
  const changed = changes(current, target);
  const labels = new Map(changed.map((c) => [c.keys[0], c.label]));
  for (const setting of SETTINGS) {
    const [key] = setting.keys;
    if (force.includes(key) && target[key] !== undefined && known(setting, current))
      labels.set(key, setting.label);
  }
  const next = { ...current, ...target } as Values;
  const rules: Step & { kind: "rules" } = { kind: "rules", labels: [], patch: {}, lists };
  const steps: Step[] = [];
  for (const setting of SETTINGS) {
    const [key] = setting.keys;
    const label = labels.get(key);
    if (!label) continue;
    if (key in modes)
      steps.push({ kind: "mode", labels: [label], ...modes[key as keyof typeof modes](next) });
    else if (key === "raidAccept")
      steps.push({ kind: "raids", labels: [label], accept: next.raidAccept });
    else {
      rules.labels.push(label);
      Object.assign(rules.patch, Object.fromEntries(setting.keys.map((k) => [k, next[k]])));
    }
  }
  if (lists.terms !== undefined) rules.labels.push("Blocked words and phrases");
  if (lists.permitted !== undefined) rules.labels.push("Permitted terms");
  // The rules go first: the filters are in place before the chat modes change.
  return rules.labels.length ? [rules, ...steps] : steps;
}
