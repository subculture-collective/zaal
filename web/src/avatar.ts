// A channel's avatar: the image a streamer uploads, which controld makes square and serves from
// the site's own address; see control/README.md#channel-avatar. The server checks every rule.

/** The largest file the server takes. */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

/** What the file picker offers; the server decides from the file's bytes. */
export const AVATAR_ACCEPT = "image/jpeg,image/png,image/webp";

/** The side of the stored image, at most. */
export const AVATAR_MAX_SIDE = 300;

/** The path of a channel's avatar, for the upload (PUT) and the removal (DELETE). */
export function avatarPath(channel: string): string {
  return `/api/channels/${encodeURIComponent(channel)}/avatar`;
}

/**
 * Why a chosen file is not sent, or undefined. Only the size: it saves sending a file the server
 * would cut off, which the browser reports as a network error and not as the server's message. The
 * type is the server's to decide from the bytes.
 */
export function avatarFileProblem(file: { size: number }): string | undefined {
  if (file.size === 0) return "image: choose an image file";
  if (file.size > AVATAR_MAX_BYTES) return `image: at most ${AVATAR_MAX_BYTES >> 20} MB`;
  return undefined;
}

/** The first letter or digit of a name in upper case, for the round badge; "?" when it has none. */
export function initialOf(name: string): string {
  return (name.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
}

/**
 * The address an `<img>` may load for a channel's avatar: an uploaded one on this site (a path
 * that starts with one slash) or a pasted https or http URL; undefined for anything else, which
 * shows the initial.
 */
export function avatarSource(url: string | null | undefined): string | undefined {
  const value = url?.trim();
  if (!value) return undefined;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  return /^https?:\/\//i.test(value) ? value : undefined;
}

/** What a round badge shows: the image, or the name's initial. */
export type AvatarView = { kind: "image"; src: string } | { kind: "initial"; letter: string };

/**
 * Picks what to show for a channel. `failed` is the source an image already failed to load, so a
 * broken one shows the initial and a changed one gets a try.
 */
export function avatarView(
  name: string,
  url: string | null | undefined,
  failed?: string,
): AvatarView {
  const src = avatarSource(url);
  if (src === undefined || src === failed) return { kind: "initial", letter: initialOf(name) };
  return { kind: "image", src };
}
