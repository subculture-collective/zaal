// The bell's My channel tab: what others did on the streamer's channel, and where on the
// dashboard each thing is dealt with. No framework here, so node:test covers it.

import { fromHistory, wording } from "./activity.ts";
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

export function entries(events: ChannelEvent[]): Entry[] {
  return fromHistory(events).map((event) => {
    const [href, section] =
      event.type === "appeal"
        ? ["/desk#review", "Review and appeals"]
        : event.type === "raid.in"
          ? ["/desk#raids", "Raids and screening"]
          : event.type === "redemption"
            ? ["/desk#points", "Channel points"]
            : // Followers have no section of their own; the activity feed is in live controls.
              ["/desk#live", "Live controls"];
    return { id: event.id, at: event.at, text: wording(event), href, section };
  });
}
