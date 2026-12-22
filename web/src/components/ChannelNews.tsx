// The bell's My channel tab. The read mark is kept by the server, so it carries across devices.

import { useCallback, useEffect, useState } from "react";
import { api, type User } from "../account-api.ts";
import { when } from "../activity.ts";
import { entries, type News } from "../channel-news.ts";

const refreshMs = 30_000;

/** The signed-in streamer's channel news; nothing for anyone else. */
export function useChannelNews(streamer: User | undefined) {
  const [news, setNews] = useState<News>();
  const [failed, setFailed] = useState(false);
  const name = streamer?.name;
  useEffect(() => {
    setNews(undefined);
    setFailed(false);
    if (!name) return;
    let live = true;
    async function load() {
      try {
        const next = await api<News>("GET", "/api/channel/events/away");
        if (!live) return;
        setNews(next);
        setFailed(false);
      } catch {
        if (live) setFailed(true);
      }
    }
    void load();
    const timer = setInterval(() => void load(), refreshMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [name]);
  const markSeen = useCallback((at: number) => {
    setNews((news) => news && { ...news, seen: at, unread: 0 });
    // If this fails, the next refresh brings the count back.
    void api("PUT", "/api/channel/events/seen", { at }).catch(() => {});
  }, []);
  return { news, failed, markSeen };
}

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
