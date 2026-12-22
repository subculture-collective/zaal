// What a streamer says about their stream and channel, as the control plane keeps it; see
// control/README.md#channel-info. The server checks every rule.

export interface Link {
  label: string;
  url: string;
}

/** A block of the about section: plain text, an image and a link, any of which may be empty. */
export interface Panel {
  title: string;
  text: string;
  image_url: string;
  link_url: string;
}

export interface ChannelInfo {
  /** Public follower count returned by GET only. */
  followers?: number;
  title: string;
  category: string;
  tags: string[];
  /** An ISO 639 code, or empty. */
  language: string;
  mature: boolean;
  /** The avatar, on the site's own address, or a URL pasted before uploads; the server sets it. */
  avatar_url: string;
  about: string;
  /** The chat rules, at most 500 characters; empty for none. */
  rules: string;
  /** Counts the saves that changed `rules`; the server sets it. */
  rules_version: number;
  /** The channel page's highlight colour as #rrggbb, or empty for Zaal's own. */
  accent: string;
  /** The uploaded banner's address, or empty; the server sets it. */
  banner_url: string;
  links: Link[];
  panels: Panel[];
}

export const MAX_TAGS = 10;
export const MAX_LINKS = 5;
export const MAX_PANELS = 10;

/** The languages the account page offers, by ISO 639-1 code. */
export const LANGUAGES: Record<string, string> = {
  ar: "Arabic",
  de: "German",
  en: "English",
  es: "Spanish",
  fr: "French",
  hi: "Hindi",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  nl: "Dutch",
  pl: "Polish",
  pt: "Portuguese",
  ru: "Russian",
  sv: "Swedish",
  tr: "Turkish",
  uk: "Ukrainian",
  zh: "Chinese",
};

/** The name of a language code, or the code itself when the page does not know it. */
export function languageName(code: string): string {
  return LANGUAGES[code] ?? code;
}

export function infoPath(channel: string): string {
  return `/api/channels/${encodeURIComponent(channel)}/info`;
}

/** The channel of a stream such as `alice.hang`, or undefined for a broadcast that is not one. */
export function channelOfStream(stream: string): string | undefined {
  return /^([a-z0-9_]{3,25})\.hang$/.exec(stream)?.[1];
}

/** Tags as typed in one field: separated by commas or spaces, an optional leading #. */
export function parseTags(typed: string): string[] {
  return typed
    .split(/[\s,]+/)
    .map((tag) => tag.replace(/^#/, ""))
    .filter((tag) => tag !== "");
}

/** Whether the about section has anything to show. */
export function hasAbout(info: ChannelInfo): boolean {
  return info.about !== "" || info.links.length > 0 || info.panels.length > 0;
}

/**
 * Tells every form on the page what a save stored. The producer desk keeps a quick stream form and
 * the full channel form loaded at once; without this, saving one would send the other's stale
 * title back.
 */
export const infoSaved = new EventTarget();

export function announceInfo(channel: string, info: ChannelInfo): void {
  infoSaved.dispatchEvent(new CustomEvent<SavedInfo>("saved", { detail: { channel, info } }));
}

export type SavedInfo = { channel: string; info: ChannelInfo };

/** Calls `apply` with each save of `channel`'s info until the returned function is called. */
export function onInfoSaved(channel: string, apply: (info: ChannelInfo) => void): () => void {
  const listener = (event: Event) => {
    const { detail } = event as CustomEvent<SavedInfo>;
    if (detail.channel === channel) apply(detail.info);
  };
  infoSaved.addEventListener("saved", listener);
  return () => infoSaved.removeEventListener("saved", listener);
}
