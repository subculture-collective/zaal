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
