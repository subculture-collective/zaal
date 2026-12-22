// What a streamer chose for on-stream alerts: GET and PUT /api/channel/alerts.

export const alertKinds = ["follow", "raid", "redemption", "clip", "poll", "goal"] as const;
export type AlertKind = (typeof alertKinds)[number];

/** What one alert is: its words, how long it stays and what it carries. */
export interface AlertLook {
  seconds: number;
  /** Text with {name} and {amount}. Empty means the built-in wording. */
  message: string;
  /** Uploaded files (control/channel/alertmedia.go), or empty. */
  image: string;
  sound: string;
  /** The sound's, 0 to 100. */
  volume: number;
  /** Where the files are. The server's: a save ignores them. */
  image_url?: string;
  sound_url?: string;
  style: AlertStyle;
}

export type AlertFont = "" | "gabarito" | "mono" | "serif";
export type AlertAnimation = "" | "fade" | "slide-up" | "slide-down" | "pop";

/** How an alert looks. The defaults are the source's own look (styles/alerts.css). */
export interface AlertStyle {
  font: AlertFont;
  /** Pixels, or 0 to fit the text to the source's width. */
  size: number;
  /** Text, bar and card colours as #rrggbb. Empty means the source's own. */
  color: string;
  accent: string;
  background: string;
  /** The card's, 0 to 100. */
  opacity: number;
  /** Pixels, or null for the source's, which grows with the text. */
  padding: number | null;
  radius: number;
  in: AlertAnimation;
  out: AlertAnimation;
}

export const defaultStyle: Readonly<AlertStyle> = {
  font: "",
  size: 0,
  color: "",
  accent: "",
  background: "",
  opacity: 93,
  padding: null,
  radius: 8,
  in: "",
  out: "",
};

/** Another look for a type, used for events of at least min_amount. */
export interface AlertVariant extends AlertLook {
  /** Tells variants apart when they move. */
  id: string;
  enabled: boolean;
  min_amount: number;
  /** How often Randomize picks it, against the other matching variants. */
  weight: number;
}

/** A type's setting. Its own look is the standard alert, shown when no variant matches. */
export interface AlertSetting extends AlertLook {
  enabled: boolean;
  /** Pick among the matching variants by weight, instead of the first that matches. */
  randomize: boolean;
  variants: AlertVariant[];
}
export type AlertSettings = Record<AlertKind, AlertSetting>;

export const maxAlertVariants = 10;

/** What a type's amount is, for the types that have one. */
export const alertAmounts: Partial<Record<AlertKind, string>> = {
  raid: "viewers",
  redemption: "reward cost",
  poll: "winning votes",
  goal: "goal target",
};

const look = (style: AlertStyle = defaultStyle): AlertLook => ({
  seconds: 6,
  message: "",
  image: "",
  sound: "",
  volume: 100,
  style: { ...style },
});

// The same as defaultAlerts in control/channel/alerts.go. The demo page and a source that could
// not read its settings use these. A new object for each type: a shared one would change together with its copies.
const setting = (enabled: boolean): AlertSetting => ({
  ...look(),
  enabled,
  randomize: false,
  variants: [],
});
export const defaultAlerts: AlertSettings = {
  follow: setting(true),
  raid: setting(true),
  redemption: setting(true),
  clip: setting(true),
  poll: setting(false),
  goal: setting(false),
};

/** A new variant starts with the standard alert's style, and its own words and files. */
export const newVariant = (style?: AlertStyle): AlertVariant => ({
  ...look(style),
  id: Math.random().toString(36).slice(2, 10),
  enabled: true,
  min_amount: 0,
  weight: 1,
});

/** The look an event of this amount gets: a matching variant, or else the standard alert. */
export function pickAlert(setting: AlertSetting, amount: string, random = Math.random): AlertLook {
  const size = Number(amount) || 0;
  const matching = (setting.variants ?? []).filter((v) => v.enabled && size >= v.min_amount);
  if (!matching.length) return setting;
  if (!setting.randomize) return matching[0];
  let roll = random() * matching.reduce((sum, v) => sum + v.weight, 0);
  for (const variant of matching) {
    roll -= variant.weight;
    if (roll < 0) return variant;
  }
  return matching[matching.length - 1];
}

/** The largest files the server takes, to say so before an upload it would refuse. */
export const alertFileLimits = { image: 2 << 20, sound: 1 << 20 } as const;

export function alertFileProblem(slot: "image" | "sound", file: { size: number }) {
  if (file.size === 0) return `${slot}: choose a file`;
  if (file.size > alertFileLimits[slot])
    return `${slot}: at most ${alertFileLimits[slot] >> 20} MB`;
  return undefined;
}

export function fillAlert(message: string, name: string, amount: string) {
  // One pass, so a placeholder inside a name stays as written.
  return message.replace(/\{(name|amount)\}/g, (_, key) => (key === "name" ? name : amount));
}
