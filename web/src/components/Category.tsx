// The page of one category: its name, how many people watch it live and tabs for the live channels
// in it, its past broadcasts and its clips. The category, tab and live sort live in the URL (/category?name=<slug>&tab=&sort=), so a reload or shared link keeps them.
// The clips tab is the channel page's (Top or Recent, within a time window, kept in the URL).

import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  type Filters,
  filterChannels,
  parseFilters,
  parseSort,
  type Sort,
  sortChannels,
  sortLabels,
  sorts,
} from "../browse.ts";
import { livePage } from "../browse-tabs.ts";
import {
  categoryClips,
  categoryPage,
  categorySlug,
  parseCategoryQuery,
  type Tab,
  tabs,
} from "../category.ts";
import { type ClipView, parseClipView } from "../channel.ts";
import type { Recording } from "../past.ts";
import { getMature, listable } from "../preferences.ts";
import "../styles/channel.css";
import "../styles/directory.css";
import "../styles/category.css";
import { BrowseFilters } from "./BrowseFilters.tsx";
import { ClipsTab, List, useLoaded } from "./Channel.tsx";
import { Card } from "./Directory.tsx";
import { PastCard } from "./PastCard.tsx";
import { viewers } from "./watch/ChannelRail.tsx";
import { useLiveChannels } from "./watch/useLiveChannels.ts";

const tabLabels: Record<Tab, string> = { live: "Live", videos: "Videos", clips: "Clips" };

interface Past extends Recording {
  broadcast: string;
}

const readPlace = (search: string) => ({
  ...parseCategoryQuery(search),
  sort: parseSort(search),
  filters: parseFilters(search),
  clips: parseClipView(search, categoryClips),
});

export function Category() {
  const { slug, tab, sort, filters, clips } = readPlace(useLocation().search);
  const navigate = useNavigate();
  const channels = useLiveChannels();
  // A viewer who chose to hide mature streams (#264) does not see them here either.
  const live =
    channels &&
    listable(channels, getMature()).filter((channel) => categorySlug(channel.category) === slug);
  const shown = live && filterChannels(live, filters);
  // Live channels name the category as the most watched of them spells it.
  const name = live?.[0]?.category.trim().replace(/\s+/g, " ") || slug.replaceAll("-", " ");
  const watching = (live ?? []).reduce((sum, channel) => sum + channel.viewers, 0);

  useEffect(() => {
    document.title = slug ? `${name} · Zaal` : "Category · Zaal";
  }, [slug, name]);

  if (!slug) {
    return (
      <>
        <h1>Category</h1>
        <p>
          No category was named. <a href={livePage()}>See who is live.</a>
        </p>
      </>
    );
  }

  const go = (next: Tab, nextSort: Sort = "viewers", nextClips: ClipView = categoryClips) => {
    void navigate(categoryPage(slug, next, nextSort, filters, nextClips), {
      preventScrollReset: true,
      flushSync: true,
    });
  };
  const filter = (next: Filters) => {
    void navigate(categoryPage(slug, "live", sort, next), {
      replace: true,
      preventScrollReset: true,
      flushSync: true,
    });
  };
  const plain = (event: React.MouseEvent) =>
    !(event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0);

  return (
    <div className="channel-page">
      <header className="category-head">
        <div>
          <h1>{name}</h1>
          <p className="channel-meta" data-testid="category-viewers">
            {live === undefined ? (
              <span className="quiet">Loading…</span>
            ) : (
              <>
                <strong>{viewers(watching)}</strong>
                <span className="quiet">
                  {live.length} live {live.length === 1 ? "channel" : "channels"}
                </span>
              </>
            )}
          </p>
        </div>
      </header>
      <nav className="channel-tabs" aria-label="Category">
        {tabs.map((id) => (
          <a
            key={id}
            href={categoryPage(slug, id, "viewers", filters)}
            aria-current={id === tab ? "page" : undefined}
            onClick={(event) => {
              if (!plain(event)) return;
              event.preventDefault();
              go(id);
            }}
          >
            {tabLabels[id]}
          </a>
        ))}
      </nav>
      <section className="channel-panel" aria-label={tabLabels[tab]}>
        {tab === "live" && (
          <>
            <nav className="channel-sort" aria-label="Sort channels">
              {sorts.map((id) => (
                <a
                  key={id}
                  href={categoryPage(slug, "live", id, filters)}
                  aria-current={id === sort ? "true" : undefined}
                  onClick={(event) => {
                    if (!plain(event)) return;
                    event.preventDefault();
                    go("live", id);
                  }}
                >
                  {sortLabels[id]}
                </a>
              ))}
            </nav>
            {live && live.length > 0 && (
              <BrowseFilters channels={live} filters={filters} onChange={filter} />
            )}
            {live === undefined ? (
              <p className="quiet">Loading…</p>
            ) : live.length === 0 ? (
              <p className="quiet">No one is live in {name} right now.</p>
            ) : shown?.length === 0 ? (
              <p className="quiet">No live channel in {name} matches the filters.</p>
            ) : (
              <ul className="cards" aria-label="Live channels">
                {sortChannels(shown ?? [], sort).map((channel) => (
                  <Card key={channel.broadcast} channel={channel} />
                ))}
              </ul>
            )}
          </>
        )}
        {tab === "videos" && <Videos slug={slug} />}
        {tab === "clips" && (
          <ClipsTab
            filter={{ category: slug }}
            href={(next) => categoryPage(slug, "clips", undefined, filters, next)}
            view={clips}
            onView={(next) => go("clips", sort, next)}
          />
        )}
      </section>
    </div>
  );
}

/** The newest past broadcasts under the category, from every channel. */
function Videos({ slug }: { slug: string }) {
  const state = useLoaded<Past>(async (signal) => {
    const response = await fetch(`/api/vods?${new URLSearchParams({ category: slug })}`, {
      signal,
    });
    if (response.status === 503) return [];
    if (!response.ok) throw new Error(`videos: ${response.status}`);
    return ((await response.json()) as { recordings: Past[] }).recordings;
  }, slug);
  return (
    <List state={state} empty="No past broadcasts in this category yet.">
      {(recordings) => (
        <ul className="channel-list cards" aria-label="Past broadcasts">
          {recordings.map((recording) => (
            <PastCard
              key={`${recording.broadcast}/${recording.id}`}
              broadcast={recording.broadcast}
              item={recording}
            />
          ))}
        </ul>
      )}
    </List>
  );
}
