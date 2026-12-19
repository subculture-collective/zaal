// Browse: three tabs, kept in the URL (browse-tabs.ts). Categories, the default, is a tile for each
// category with a live channel. Live channels is the channels that are live now as cards, with
// their approximate viewer counts, sorted by viewers, high to low or low to high, or by when they started (kept in the URL). It asks the
// control plane again every 2 s; see control/README.md. Scrolling to the end of the cards shows
// more, and so does "Load more".

import { useEffect, useRef, useState } from "react";
import { initialOf } from "../avatar.ts";
import {
  type Filters,
  filterChannels,
  pageSize,
  parseFilters,
  parseSort,
  type Sort,
  sortChannels,
  sortLabels,
  sorts,
} from "../browse.ts";
import {
  type BrowseTab,
  browseTabPage,
  browseTabs,
  categoryTiles,
  livePage,
  parseBrowseTab,
} from "../browse-tabs.ts";
import { categoryPage } from "../category.ts";
import { channelPage } from "../channel.ts";
import { getMature, listable } from "../preferences.ts";
import { cardTags, cardTitle, viewers as viewerLabel } from "../stream-card.ts";
import "../styles/channel.css";
import "../styles/directory.css";
import { Avatar } from "./Avatar.tsx";
import { BrowseFilters } from "./BrowseFilters.tsx";
import { ClipFeed } from "./Channel.tsx";
import { FollowButton } from "./FollowButton.tsx";
import { Shell } from "./Shell.tsx";
import { useLiveChannels } from "./watch/useLiveChannels.ts";

export interface Channel {
  name: string;
  broadcast: string;
  viewers: number;
  /** An ISO 8601 time: when the control plane first saw the stream. */
  started_at?: string;
  /** What the streamer says about the stream; empty when they have not said. */
  title: string;
  category: string;
  tags: string[];
  /** An ISO 639 code, or empty. */
  language: string;
  mature: boolean;
  /** The avatar's address, empty for none; missing from an older control plane. */
  avatar_url?: string;
  still?: string;
}

const refreshMs = 2000;

interface Listing {
  channels: Channel[];
  status: string;
}

const tabLabels: Record<BrowseTab, string> = {
  categories: "Categories",
  live: "Live channels",
  clips: "Clips",
};

export function Directory() {
  const [tab, setTab] = useState(() => parseBrowseTab(window.location.search));
  useEffect(() => {
    const onPop = () => setTab(parseBrowseTab(window.location.search));
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  return (
    <Shell current="directory" sidebar>
      <h1>Browse</h1>
      <p>
        <a href="/account.html">Sign in or sign up</a> to chat. Watching needs no account.
      </p>
      <nav className="channel-tabs" aria-label="Browse">
        {browseTabs.map((id) => (
          <a
            key={id}
            href={browseTabPage(id)}
            aria-current={id === tab ? "page" : undefined}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              history.pushState(null, "", browseTabPage(id));
              setTab(id);
            }}
          >
            {tabLabels[id]}
          </a>
        ))}
      </nav>
      {tab === "categories" && <Categories />}
      {tab === "live" && <LiveChannels />}
      {tab === "clips" && <ClipFeed base={browseTabPage("clips")} />}
    </Shell>
  );
}

/** A tile for each category with a live channel, most watched first. */
function Categories() {
  const channels = useLiveChannels();
  // A viewer who chose to hide mature streams (#264) does not see them in the counts either.
  const tiles = channels && categoryTiles(listable(channels, getMature()));
  return (
    <section className="browse-panel" aria-label="Categories">
      {tiles === undefined ? (
        <p role="status" className="quiet">
          Loading…
        </p>
      ) : tiles.length === 0 ? (
        <p role="status" className="quiet">
          No category has a live channel right now. <a href={livePage()}>See live channels.</a>
        </p>
      ) : (
        <CategoryTiles tiles={tiles} />
      )}
    </section>
  );
}

export function CategoryTiles({ tiles }: { tiles: ReturnType<typeof categoryTiles> }) {
  return (
    <ul className="tiles" aria-label="Categories">
      {tiles.map((tile) => (
        <li key={tile.slug}>
          <a className="tile" href={categoryPage(tile.slug)}>
            <span className="tile-name">{tile.name}</span>
            <span className="tile-counts">
              <span className="mono">{viewerLabel(tile.viewers)}</span>
              <span className="quiet">
                {tile.channels} live {tile.channels === 1 ? "channel" : "channels"}
              </span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

function LiveChannels() {
  const [listing, setListing] = useState<Listing>({ channels: [], status: "loading" });
  const [sort, setSort] = useState<Sort>(() => parseSort(window.location.search));
  const [filters, setFilters] = useState<Filters>(() => parseFilters(window.location.search));
  const [shown, setShown] = useState(pageSize);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    async function refresh(): Promise<void> {
      try {
        const response = await fetch("/api/directory", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) throw new Error(`${response.status}`);
        const { channels: all } = (await response.json()) as { channels: Channel[] };
        const channels = listable(all, getMature());
        setListing({
          channels,
          status: channels.length ? `${channels.length} live now` : "no one is live right now",
        });
      } catch {
        if (controller.signal.aborted) return;
        // An old list could show a stream that has ended.
        setListing({ channels: [], status: "cannot load the directory; trying again" });
      }
      timer = setTimeout(refresh, refreshMs);
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  const channels = sortChannels(filterChannels(listing.channels, filters), sort);

  function choose(next: Sort, nextFilters: Filters = filters) {
    setSort(next);
    setFilters(nextFilters);
    setShown(pageSize);
    history.replaceState(null, "", livePage(next, nextFilters));
  }

  return (
    <>
      <div className="browse-bar">
        <p role="status" className="quiet">
          {listing.channels.length && !channels.length
            ? "no live channel matches the filters"
            : listing.status}
        </p>
        <label className="browse-sort">
          Sort by{" "}
          <select value={sort} onChange={(event) => choose(event.target.value as Sort)}>
            {sorts.map((id) => (
              <option key={id} value={id}>
                {sortLabels[id]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <BrowseFilters
        channels={listing.channels}
        filters={filters}
        onChange={(next) => choose(sort, next)}
      />
      <ul className="cards" aria-label="Live channels">
        {channels.slice(0, shown).map((channel) => (
          <Card key={channel.broadcast} channel={channel} />
        ))}
      </ul>
      {channels.length > shown && <LoadMore onMore={() => setShown((n) => n + pageSize)} />}
    </>
  );
}

/** The button at the end of the cards; scrolling it into view presses it. */
function LoadMore({ onMore }: { onMore: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const latest = useRef(onMore);
  latest.current = onMore;
  useEffect(() => {
    const node = button.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) latest.current();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <button ref={button} type="button" className="browse-more" onClick={onMore}>
      Load more
    </button>
  );
}

/**
 * A live stream's card, in every list of live channels: Browse, a category, Home and Following (#383).
 * From the top: the still with LIVE and the viewers over its corner, the title (two lines at most),
 * the channel and category, up to four tags, and Follow.
 */
export function Card({
  // The tags are missing from an older control plane.
  channel: { name, broadcast, viewers, title, category, started_at, avatar_url, still, tags = [] },
}: {
  channel: Channel;
}) {
  const watch = `/?broadcast=${encodeURIComponent(broadcast)}`;
  const [failedStill, setFailedStill] = useState<string>();
  const text = cardTitle(title, name);
  const { shown, more } = cardTags(tags);
  return (
    <li className="card">
      {/* LIVE and the viewers come first, so a screen reader reads them before the title. The
          still is only a bigger target for the title's link, so it is hidden from assistive
          technology and out of the tab order. */}
      <div className="card-top">
        <p className="card-live">
          <span className="live">LIVE</span>{" "}
          <span className="card-viewers mono">{viewerLabel(viewers)}</span>
        </p>
        {/* biome-ignore lint/a11y/useAnchorContent: hidden on purpose; the title is the link for assistive technology */}
        <a className="card-still" href={watch} tabIndex={-1} aria-hidden="true">
          {still && still !== failedStill ? (
            <img
              className="card-still-image"
              src={still}
              onError={() => setFailedStill(still)}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
            />
          ) : (
            <span className="card-still-initial">{initialOf(name)}</span>
          )}
        </a>
      </div>
      <div className="card-body">
        <a className="card-title" href={watch} title={text}>
          {text}
        </a>
        <p className="card-meta">
          <a
            className="card-avatar"
            href={channelPage(broadcast)}
            aria-label={`Open ${name}'s channel`}
          >
            <Avatar name={name} url={avatar_url} className="badge card-badge" />
          </a>
          <a className="channel" href={channelPage(broadcast)}>
            {name}
          </a>
          {category && (
            <span className="quiet">
              {" · "}
              <a className="category-link" href={categoryPage(category)}>
                {category}
              </a>
            </span>
          )}
        </p>
        {shown.length > 0 && (
          <ul className="card-tags" aria-label="Tags">
            {shown.map((tag) => (
              <li key={tag}>{tag}</li>
            ))}
            {more > 0 && (
              <li className="card-tags-more">
                +{more}
                <span className="card-tags-more-text"> more {more === 1 ? "tag" : "tags"}</span>
              </li>
            )}
          </ul>
        )}
        <FollowButton
          channel={{ name, broadcast, viewers, title, category, started_at, avatar_url, tags }}
          live
        />
      </div>
    </li>
  );
}
