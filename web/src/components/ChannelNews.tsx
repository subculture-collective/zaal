// The list in the bell's My channel tab. NotificationBell.tsx loads it when the tab is shown.

import type { User } from "../account-api.ts";
import { when } from "../activity.ts";
import { entries, type News } from "../channel-news.ts";

export function ChannelNewsList({
  streamer,
  news,
  failed,
  since,
  onOpen,
}: {
  streamer: User;
  news?: News;
  failed: boolean;
  /** Entries newer than this are marked unread. */
  since: number;
  onOpen: () => void;
}) {
  if (!news)
    return (
      <p className="quiet bell-empty">
        {failed ? "Could not load your channel’s events." : "Loading…"}
      </p>
    );
  if (!news.events.length)
    return <p className="quiet bell-empty">Nothing has happened on your channel yet.</p>;
  return entries(news.events, streamer).map((entry) => (
    <a
      key={entry.id}
      role="menuitem"
      className="bell-item"
      data-unread={entry.at > since || undefined}
      href={entry.href}
      onClick={onOpen}
    >
      <span className="bell-text">
        <span className="bell-title">{entry.text}</span>
        <span className="quiet">
          {when(entry.at)} · {entry.section}
        </span>
      </span>
    </a>
  ));
}
