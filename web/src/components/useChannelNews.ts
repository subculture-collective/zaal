// The count and entries behind the bell's My channel tab. The read mark is kept by the server, so
// it carries across devices. Kept apart from the list (ChannelNews.tsx), which loads later: every
// page has the bell.

import { useCallback, useEffect, useState } from "react";
import { api, type User } from "../account-api.ts";
import type { News } from "../channel-news.ts";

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
