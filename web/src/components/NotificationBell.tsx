// The bell in the top bar: the followed channels that are live now, one entry for each live
// session, with a count of those not yet opened. Opening one goes to the watch page and marks it
// read. Shown only to a signed-in viewer. A streamer also gets a My channel tab (ChannelNews.tsx),
// which counts as read once it is shown.

import { lazy, Suspense, useEffect, useState } from "react";
import type { User } from "../account-api.ts";
import { watchPage } from "../channel.ts";
import { markEntry } from "../entry.ts";
import "../styles/follow.css";
import { notificationsOf, unreadOf } from "../notifications.ts";
import { ownsChannel } from "../sections.ts";
import { watchViewer } from "../viewer.ts";
import { Avatar } from "./Avatar.tsx";
import { useChannelNews } from "./useChannelNews.ts";
import { useFollows } from "./useFollows.ts";
import { useMenu } from "./useMenu.ts";
import { viewers } from "./watch/ChannelRail.tsx";

const ChannelNewsList = lazy(async () => ({
  default: (await import("./ChannelNews.tsx")).ChannelNewsList,
}));

export function NotificationBell() {
  const [{ status, channels, read }, store] = useFollows();
  const menu = useMenu();
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => watchViewer(setUser), []);
  const streamer = status === "ready" && user && ownsChannel(user.role) ? user : undefined;
  const { news, failed, markSeen } = useChannelNews(streamer);
  const [tab, setTab] = useState<"following" | "mine">("following");
  const mine = Boolean(streamer) && tab === "mine";
  const showing = menu.open && mine;
  // The read mark as it was when the tab came up, so what was new stays marked while it shows.
  const [since, setSince] = useState<number>();
  useEffect(() => {
    if (!showing) return setSince(undefined);
    if (!news) return;
    setSince((since) => since ?? news.seen);
    if (news.unread > 0) markSeen(news.events[0].at);
  }, [showing, news, markSeen]);
  if (status !== "ready") return null;
  const all = notificationsOf(channels);
  const unread = unreadOf(all, read);
  const seen = new Set(read);
  const count = unread.length + (news?.unread ?? 0);
  return (
    <div className="bell" ref={menu.root}>
      <button
        ref={menu.button}
        type="button"
        className="bell-button"
        aria-label={count > 0 ? `Notifications, ${count} unread` : "Notifications"}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={() => menu.setOpen(!menu.open)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" width="20" height="20">
          <path
            fill="currentColor"
            d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6V11a6 6 0 0 0-4-5.7V4a2 2 0 0 0-4 0v1.3A6 6 0 0 0 6 11v5l-2 2v1h16v-1z"
          />
        </svg>
        {count > 0 && (
          <span className="bell-count" aria-hidden="true">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>
      {menu.open && (
        <div className="account-menu bell-menu" role="menu" aria-label="Notifications">
          {streamer && (
            // biome-ignore lint/a11y/useSemanticElements: a group of menu items, not form fields.
            <div role="group" aria-label="Show" className="bell-tabs">
              {(["following", "mine"] as const).map((id) => {
                const label = id === "mine" ? "My channel" : "Following";
                const waiting = id === "mine" ? (news?.unread ?? 0) : unread.length;
                return (
                  <button
                    key={id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={tab === id}
                    onClick={() => setTab(id)}
                  >
                    {label}
                    {waiting > 0 && ` (${waiting > 99 ? "99+" : waiting})`}
                  </button>
                );
              })}
            </div>
          )}
          {mine && streamer ? (
            <Suspense fallback={<p className="quiet bell-empty">Loading…</p>}>
              <ChannelNewsList
                streamer={streamer}
                news={news}
                failed={failed}
                since={since ?? news?.seen ?? 0}
                onOpen={() => menu.setOpen(false)}
              />
            </Suspense>
          ) : (
            <>
              {all.length === 0 && <p className="quiet bell-empty">No one you follow is live.</p>}
              {all.map(({ key, channel, starts }) => (
                <a
                  key={key}
                  role="menuitem"
                  className="bell-item"
                  data-unread={!seen.has(key) || undefined}
                  href={watchPage(channel.broadcast)}
                  onClick={() => {
                    markEntry("reminder", channel.broadcast);
                    store.markRead([key]);
                    menu.setOpen(false);
                  }}
                >
                  <Avatar name={channel.name} url={channel.avatar_url} />
                  <span className="bell-text">
                    <span className="bell-title">
                      {channel.name} {starts ? "is going live soon" : "is live"}
                    </span>
                    <span className="quiet">
                      {starts
                        ? new Date(starts).toLocaleString()
                        : [channel.category, viewers(channel.viewers)].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </a>
              ))}
              {unread.length > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => store.markRead(all.map((n) => n.key))}
                >
                  Mark all as read
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
