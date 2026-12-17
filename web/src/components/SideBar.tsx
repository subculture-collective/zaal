// The column on the left of the directory and channel pages: Home, Browse, and the channels the
// viewer follows (live first, offline behind Show more), or the live channels when signed out.
// Icons alone when collapsed. A channel row shows a hover card (SideCard) instead of a tooltip.
// The collapsed choice is kept in this browser. The watch page keeps its own channel rail
// (ChannelRail), so it does not use this.
import { useEffect, useMemo, useRef, useState } from "react";
import { categoryTiles } from "../browse-tabs.ts";
import { categoryPage } from "../category.ts";
import { channelPage } from "../channel.ts";
import { followedView, railChannels } from "../followed-rows.ts";
import type { Followed } from "../follows.ts";
import { sideLinks } from "../sidebar.ts";
import "../styles/sidebar.css";
import { Avatar } from "./Avatar.tsx";
import type { Channel } from "./Directory.tsx";
import { useSideCard } from "./SideCard.tsx";
import { useFollows } from "./useFollows.ts";
import { useStored } from "./watch/stored.ts";
import { useLiveChannels } from "./watch/useLiveChannels.ts";

export function SideBar({ current }: { current?: "home" | "directory" }) {
  const [open, setOpen] = useStored("zaal-sidebar-open", true);
  const [follows] = useFollows();
  return (
    <nav className="side" aria-label="Sidebar" data-open={open || undefined}>
      <button
        type="button"
        className="side-toggle"
        aria-expanded={open}
        aria-label={open ? "Collapse the sidebar" : "Expand the sidebar"}
        title={open ? "Collapse" : "Expand"}
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d={open ? "M20 5v14M16 12H4m5-5-5 5 5 5" : "M4 5v14M8 12h12m-5-5 5 5-5 5"} />
        </svg>
      </button>
      <ul className="side-list">
        {sideLinks(current).map((link) => (
          <li key={link.label}>
            <a
              href={link.href}
              aria-current={link.current ? "page" : undefined}
              title={open ? undefined : link.label}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d={link.icon} />
              </svg>
              <span className={open ? "side-name" : "sr"}>{link.label}</span>
            </a>
          </li>
        ))}
      </ul>
      {follows.status === "signedOut" && <LiveList open={open} />}
      {follows.status === "ready" && <FollowedList open={open} channels={follows.channels} />}
      {open && follows.status === "ready" && <LiveList open follows={follows.channels} />}
    </nav>
  );
}

/** The channels live now, excluding follows when signed in. */
function LiveList({ open, follows }: { open: boolean; follows?: Followed[] }) {
  const directory = useLiveChannels();
  const [more, setMore] = useState(0);
  const live = useMemo(() => {
    if (!follows) return directory;
    const known = new Set(follows.map((channel) => channel.broadcast));
    return directory?.filter((channel) => !known.has(channel.broadcast));
  }, [directory, follows]);
  const limit = 10 * (more + 1);
  const channels = useMemo(() => (follows ? live?.slice(0, limit) : live), [live, limit, follows]);
  const cards = useMemo(
    () => channels?.map((channel) => ({ ...channel, live: true })) ?? [],
    [channels],
  );
  const { rowProps, card } = useSideCard(cards);
  return (
    <>
      {(!follows || !!live?.length) && (
        <>
          <h2 className="side-title">Live channels</h2>
          <ul className="side-list" aria-label="Live channels in the sidebar">
            {channels?.map((channel) => (
              <li key={channel.broadcast}>
                <a
                  href={`/?${new URLSearchParams({ broadcast: channel.broadcast })}`}
                  {...rowProps(channel.broadcast)}
                >
                  <span className="side-face">
                    <Avatar name={channel.name} url={channel.avatar_url} className="side-badge" />
                  </span>
                  <span className={open ? "side-name" : "sr"}>{channel.name}</span>
                  {open && <span className="side-viewers">{channel.viewers}</span>}
                </a>
              </li>
            ))}
            {follows && live && (
              <More
                canMore={live.length > limit}
                canLess={more > 0}
                more={more}
                setMore={setMore}
              />
            )}
            {open && channels?.length === 0 && <li className="quiet side-empty">No one is live</li>}
          </ul>
          {card}
        </>
      )}
      {follows && directory && <Categories channels={directory} />}
    </>
  );
}

/**
 * The followed channels (#382): up to 10 live ones, each with its category and viewers, then
 * Show more and Show less. Show more adds the next 10 rows, offline channels last, dimmed and
 * marked Offline. The collapsed rail keeps the live channels' avatars and has no Show more.
 */
function FollowedList({ open, channels }: { open: boolean; channels: Followed[] }) {
  const [more, setMore] = useState(0);
  const view = open
    ? followedView(channels, more)
    : { rows: railChannels(channels), live: 0, canMore: false, canLess: false };
  const { rowProps, card } = useSideCard(view.rows);
  return (
    <>
      <h2 className="side-title">Followed channels</h2>
      <ul className="side-list" aria-label="Followed channels in the sidebar">
        {view.rows.map((channel) => (
          <li key={channel.broadcast}>
            <a
              href={
                channel.live
                  ? `/?${new URLSearchParams({ broadcast: channel.broadcast })}`
                  : channelPage(channel.broadcast)
              }
              {...rowProps(channel.broadcast)}
              data-live={channel.live || undefined}
              data-offline={channel.live ? undefined : true}
            >
              <span className="side-face">
                <Avatar name={channel.name} url={channel.avatar_url} className="side-badge" />
              </span>
              {open ? (
                <span className="side-who">
                  <span className="side-name">{channel.name}</span>
                  {channel.live && channel.category && (
                    <span className="side-category">{channel.category}</span>
                  )}
                </span>
              ) : (
                <span className="sr">{channel.name}</span>
              )}
              {channel.live ? (
                <span className={open ? "side-viewers" : "sr"}>
                  <span className="sr">Live, </span>
                  {channel.viewers}
                </span>
              ) : (
                <span className="side-offline">Offline</span>
              )}
            </a>
          </li>
        ))}
        {open && channels.length === 0 && (
          <li className="quiet side-empty">Follow a channel to see it here</li>
        )}
        {open && channels.length > 0 && view.live === 0 && more === 0 && (
          <li className="quiet side-empty">No one you follow is live</li>
        )}
        <More canMore={view.canMore} canLess={view.canLess} more={more} setMore={setMore} />
      </ul>
      {card}
    </>
  );
}

function More({
  canMore,
  canLess,
  more,
  setMore,
}: {
  canMore: boolean;
  canLess: boolean;
  more: number;
  setMore: (value: number) => void;
}) {
  // A pressed control that goes away hands focus to the other one, so it is never lost.
  const moreButton = useRef<HTMLButtonElement>(null);
  const lessButton = useRef<HTMLButtonElement>(null);
  const handOver = useRef<"more" | "less" | null>(null);
  useEffect(() => {
    const target = handOver.current;
    handOver.current = null;
    if (target === "more" && !moreButton.current) lessButton.current?.focus();
    if (target === "less" && !lessButton.current) moreButton.current?.focus();
  });
  if (!canMore && !canLess) return null;
  return (
    <li className="side-more">
      {canMore && (
        <button
          type="button"
          ref={moreButton}
          onClick={() => {
            handOver.current = "more";
            setMore(more + 1);
          }}
        >
          Show more
        </button>
      )}
      {canLess && (
        <button
          type="button"
          ref={lessButton}
          onClick={() => {
            handOver.current = "less";
            setMore(0);
          }}
        >
          Show less
        </button>
      )}
    </li>
  );
}

function Categories({ channels }: { channels: Channel[] }) {
  const [more, setMore] = useState(0);
  const tiles = useMemo(() => categoryTiles(channels), [channels]);
  if (!tiles.length) return null;
  const limit = 5 * (more + 1);
  return (
    <>
      <h2 className="side-title">Categories</h2>
      <ul className="side-list" aria-label="Categories in the sidebar">
        {tiles.slice(0, limit).map((tile) => (
          <li key={tile.slug}>
            <a href={categoryPage(tile.slug)}>
              <span className="side-name">{tile.name}</span>
              <span className="side-viewers">{tile.viewers}</span>
            </a>
          </li>
        ))}
        <More canMore={tiles.length > limit} canLess={more > 0} more={more} setMore={setMore} />
      </ul>
    </>
  );
}
