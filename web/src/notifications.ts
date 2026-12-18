// The bell's notifications (#244): one per live session of a followed channel, found by its
// channel and `started_at`. They come from the follow list, so nothing is stored but which the
// viewer has read, in this browser (see follow-store.ts). A session that ended before the page
// was opened has no entry: only what is live now is listed.

import type { Followed } from "./follows.ts";

export interface Notification {
  /** Channel and start time: the same session is the same notification. */
  key: string;
  channel: Followed;
  starts?: string;
}

/** How many read marks are kept; older sessions have long ended. */
export const readLimit = 200;

export function sessionKey(channel: Pick<Followed, "broadcast" | "started_at">): string {
  return `${channel.broadcast}|${channel.started_at}`;
}

/** Schedule reminders have their own opt-in and stay keyed across polls. */
export function notificationsOf(channels: Followed[]): Notification[] {
  const result: Notification[] = [];
  for (const channel of channels) {
    if (channel.live && channel.started_at && channel.notify !== false)
      result.push({ key: sessionKey(channel), channel });
    for (const starts of channel.upcoming ?? [])
      result.push({ key: `soon|${channel.broadcast}|${starts}`, channel, starts });
  }
  return result.sort(
    (a, b) =>
      Date.parse(b.starts ?? b.channel.started_at ?? "") -
        Date.parse(a.starts ?? a.channel.started_at ?? "") || a.key.localeCompare(b.key),
  );
}

export function unreadOf(notifications: Notification[], read: readonly string[]): Notification[] {
  const seen = new Set(read);
  return notifications.filter((notification) => !seen.has(notification.key));
}

/** The read marks with these added, the oldest dropped past the limit. */
export function withRead(read: readonly string[], keys: readonly string[]): string[] {
  const seen = new Set(read);
  const added = keys.filter((key) => !seen.has(key));
  return added.length === 0 ? [...read] : [...read, ...new Set(added)].slice(-readLimit);
}
