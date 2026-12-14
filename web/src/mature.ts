// The confirmation before a stream the streamer marked mature plays (#263). The choice lasts for
// the browser session, per channel.

import { getMature } from "./preferences.ts";

const key = (channel: string) => `zaal-mature-ok:${channel}`;

/** True when the viewer's preference (#264) is to play mature streams without asking. */
export function allowsMature(storage?: Pick<Storage, "getItem">): boolean {
  return getMature(storage) === "show";
}

/** True when the viewer has already confirmed this channel in this session. */
export function matureConfirmed(
  channel: string,
  storage: Pick<Storage, "getItem"> = sessionStorage,
): boolean {
  try {
    return storage.getItem(key(channel)) === "1";
  } catch {
    return false;
  }
}

/** Remembers the confirmation; where storage is missing it lasts for the page only. */
export function confirmMature(
  channel: string,
  storage: Pick<Storage, "setItem"> = sessionStorage,
): void {
  try {
    storage.setItem(key(channel), "1");
  } catch {
    // Kept for this page only.
  }
}

/** Go home: the app's home page, the one the brand link and the sidebar's Home open. A link, not
 * a step back, so a viewer who came from another site stays on this one. Not `/`, which is the
 * product site on the live host and a watch page in development. */
export const homeHref = "/home.html";

/** The account page's Preferences tab, where the viewer can choose to play mature streams
 * without asking. The preference is kept in the browser, so it works signed out too. */
export const preferencesHref = "/account.html#preferences";

/** What the warning says. The streamer's name leads the heading so it is the first thing read. */
export function matureWarning(channel: string): { heading: string; text: string } {
  return {
    heading: `${channel} marked this stream as for adults`,
    text: "It may contain content that is not suitable for everyone.",
  };
}
