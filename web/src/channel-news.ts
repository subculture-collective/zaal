// The bell's My channel tab: what others did on the streamer's channel, and where on the
// dashboard each thing is dealt with. No framework here, so node:test covers it.

import { fromHistory, wording } from "./activity.ts";
import { broadcastOf, channelOf } from "./channel.ts";
import type { ChannelEvent } from "./channel-events.ts";

/** GET /api/channel/events/away. `seen` and each `at` are in microseconds. */
export interface News {
  events: ChannelEvent[];
  /** When the streamer last looked, on any device; 0 if never. */
  seen: number;
  /** How many are newer than that, counted up to 100. */
  unread: number;
}

export interface Entry {
  id: string;
  at: number;
  text: string;
  /** The dashboard section that deals with it, and its name. */
  href: string;
  section: string;
}

export function entries(events: ChannelEvent[], user: { name: string; role: string }): Entry[] {
  // An admin's moderation page is the platform's unless the address names a channel.
  const moderation =
    user.role === "admin"
      ? `/moderate?broadcast=${broadcastOf(channelOf(user.name))}`
      : "/moderate";
  return fromHistory(events).map((event) => {
    const [href, section] =
      event.type === "appeal"
        ? [moderation, "Moderation console"]
        : event.type === "raid.in"
          ? ["/desk#raids", "Raids and screening"]
          : event.type === "redemption"
            ? ["/desk#points", "Channel points"]
            : // Followers have no section of their own; the activity feed is in live controls.
              ["/desk#live", "Live controls"];
    return { id: event.id, at: event.at, text: wording(event), href, section };
  });
}
