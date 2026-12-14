// What the Stage page says and asks about invite links, apart from React: the lifetimes a
// streamer may choose from, how an expiry reads, and the notes about joining. The API takes
// 5 minutes to 24 hours (control/auth/stage.go); these are four steps within that.

export interface InviteLifetime {
  /** What the choice says. */
  label: string;
  /** The `expires_in` the API is sent. */
  seconds: number;
}

export const inviteLifetimes: readonly InviteLifetime[] = [
  { label: "15 minutes", seconds: 15 * 60 },
  { label: "1 hour", seconds: 60 * 60 },
  { label: "8 hours", seconds: 8 * 60 * 60 },
  { label: "24 hours", seconds: 24 * 60 * 60 },
];

/** What an invite lasts when the streamer has not chosen: the API's own default. */
export const defaultInviteLifetime = 60 * 60;

/** When a link made at `now` with this lifetime stops working, as the API reports it. */
export function expiresAt(now: Date, seconds: number): Date {
  return new Date(now.getTime() + seconds * 1000);
}

/**
 * An expiry as a person reads it: the time alone when it falls on the same day as `now`,
 * with the weekday otherwise, as a 24-hour invite always does.
 */
export function formatExpiry(expires: Date, now: Date, locale?: string, timeZone?: string): string {
  const day = (date: Date) => date.toLocaleDateString(locale, { timeZone });
  const time = expires.toLocaleTimeString(locale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
  if (day(expires) === day(now)) return time;
  const weekday = expires.toLocaleDateString(locale, { timeZone, weekday: "short" });
  return `${weekday} ${time}`;
}

/**
 * What the streamer reads beside the invite controls. Guests are mixed into the broadcast, which
 * is recorded (control/README.md#stage). A link works for anyone who has it until it expires or
 * the streamer revokes their invite links, and neither removes a guest who is already on stage.
 */
export const hostNote =
  "Guests appear in the broadcast and in its recording. An invite link works for anyone who has it until it expires or you revoke your invite links. Guests already on stage stay.";

/** What a guest reads above Join. */
export const guestNote =
  "When you join, you appear in the streamer's broadcast and in its recording. This invite works until it expires or the streamer revokes it.";
