// The page of one channel: banner, avatar, name, live status and the actions, then the tabs
// home, videos, clips and about. The tab lives in the URL (?tab=), so a reload or a shared link
// keeps it. The Follow button (#239) joins `channel-actions`; the offline banner (#248) goes above
// the tab panel; the videos, about and clips tabs (#249, #250, #255) replace their panels.

import { type ReactNode, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { accentStyle } from "../accent.ts";
import { livePage } from "../browse-tabs.ts";
import { categoryPage } from "../category.ts";
import {
  broadcastOf,
  type ClipSort,
  type ClipView,
  type ClipWindow,
  channelPage,
  clipWindows,
  parseChannelLocation,
  parseClipView,
  type Tab,
  tabs,
  type VideoFilter,
  type VideoSort,
  watchPage,
} from "../channel.ts";
import { homeClips, recentCategories, topClips } from "../channel-home.ts";
import { type ChannelInfo, hasAbout, infoPath } from "../channel-info.ts";
import type { Clip } from "../clips.ts";
import { channelOf } from "../emotes.ts";
import {
  formatDuration,
  pastBroadcasts,
  type Recording,
  sortRecordings,
  vodPage,
} from "../past.ts";
import { PointBalance } from "./PointBalance.tsx";
import "../styles/channel.css";
import { watchViewer } from "../viewer.ts";
import { MyAppeals } from "./Appeals.tsx";
import { Avatar } from "./Avatar.tsx";
import { FeaturedItem, SuggestedChannels, useChannelHome } from "./Featured.tsx";
import { FollowButton } from "./FollowButton.tsx";
import { HighlightCards } from "./HighlightCards.tsx";
import { ChannelLevels } from "./Levels.tsx";
import { ClipCard, PastCard } from "./PastCard.tsx";
import { Schedule } from "./Schedule.tsx";
import { Suggestions } from "./Suggestions.tsx";
import { WatchQueue } from "./WatchQueue.tsx";
import { About } from "./watch/About.tsx";
import { viewers } from "./watch/ChannelRail.tsx";
import { ReportMenu } from "./watch/ReportMenu.tsx";
import { useLiveChannels } from "./watch/useLiveChannels.ts";

const tabLabels: Record<Tab, string> = {
  home: "Home",
  videos: "Videos",
  clips: "Clips",
  about: "About",
};

export function Channel() {
  const route = useLocation();
  const navigate = useNavigate();
  const { name, tab, sort, clips } = parseChannelLocation(route.pathname, route.search);
  const broadcast = broadcastOf(name);
  const channels = useLiveChannels();
  const listed = channels?.find((channel) => channel.broadcast === broadcast);
  const shownName = listed?.name ?? name;
  // The header's avatar, live or not; the directory has it only while the channel is live.
  const head = useLoaded<ChannelInfo>(async (signal) => {
    if (!name) return [];
    const response = await fetch(infoPath(name), { signal });
    if (!response.ok) throw new Error(`info: ${response.status}`);
    return [(await response.json()) as ChannelInfo];
  }, name);
  const [owner, setOwner] = useState(false);
  useEffect(
    () => watchViewer((user) => setOwner(user !== null && channelOf(user.name) === name)),
    [name],
  );
  const info = head.kind === "ready" ? head.items[0] : undefined;
  const accent = accentStyle(info?.accent);
  const followers = head.kind === "ready" ? head.items[0]?.followers : undefined;
  const avatar = head.kind === "ready" ? head.items[0]?.avatar_url : listed?.avatar_url;

  useEffect(() => {
    document.title = name ? `${shownName} · Zaal` : "Channel · Zaal";
  }, [name, shownName]);

  if (!name) {
    return (
      <div className="channel-page">
        <h1>Channel</h1>
        <p>
          No channel was named. <a href={livePage()}>See who is live.</a>
        </p>
      </div>
    );
  }

  const move = (to: string) => void navigate(to, { preventScrollReset: true });

  return (
    <div className="channel-page" data-accent={accent ? "" : undefined} style={accent}>
      {info?.banner_url ? (
        <img className="channel-banner" src={info.banner_url} alt="" />
      ) : (
        <div className="channel-banner" aria-hidden="true" />
      )}
      <header className="channel-head">
        <div className="channel-avatar" aria-hidden="true">
          <Avatar name={shownName} url={avatar} />
          {listed && <span className="live-tag">LIVE</span>}
        </div>
        <div className="channel-title">
          <h1>{shownName}</h1>
          <p className="channel-meta">
            {listed ? (
              <span className="channel-live" data-testid="channel-live">
                <strong>LIVE</strong> · {viewers(listed.viewers)}
              </span>
            ) : (
              channels !== undefined && <span className="quiet">Offline</span>
            )}
            {followers !== undefined && (
              <span className="quiet" data-testid="channel-followers">
                {followers} {followers === 1 ? "follower" : "followers"}
              </span>
            )}
          </p>
        </div>
        <div className="channel-actions">
          <PointBalance channel={name} />
          <FollowButton
            channel={{ ...listed, name: shownName, broadcast }}
            live={listed !== undefined}
          />
          {owner && <a href="/desk#channel">Edit channel</a>}
          <ShareButton />
        </div>
      </header>
      <ChannelLevels key={name} channel={name} />
      <MyAppeals key={broadcast} channel={`chat:${broadcast}`} />
      <nav className="channel-tabs" aria-label="Channel">
        {tabs.map((id) => (
          <Link
            key={id}
            to={channelPage(broadcast, id)}
            aria-current={id === tab ? "page" : undefined}
            preventScrollReset
          >
            {tabLabels[id]}
          </Link>
        ))}
      </nav>
      <section className="channel-panel" aria-label={tabLabels[tab]}>
        {tab === "home" && (
          <Home
            channel={name}
            broadcast={broadcast}
            name={shownName}
            live={listed !== undefined}
            offline={channels !== undefined && listed === undefined}
          />
        )}
        {tab === "home" && <Schedule key={name} owner={owner} name={name} />}
        {tab === "videos" && (
          <VideosTab
            broadcast={broadcast}
            sort={sort}
            onSort={(next) => {
              move(channelPage(broadcast, "videos", next));
            }}
          />
        )}
        {tab === "clips" && (
          <ClipsTab
            filter={{ channel: broadcast }}
            href={(next) => channelPage(broadcast, "clips", "recent", next)}
            view={clips}
            onView={(next) => {
              move(channelPage(broadcast, "clips", sort, next));
            }}
          />
        )}
        {tab === "home" && <Suggestions key={`suggestions-${name}`} name={name} />}
        {tab === "about" && <AboutTab owner={owner} name={name} shownName={shownName} />}
      </section>
    </div>
  );
}

/** The about tab: the streamer's bio, links and panels, or a line saying there are none. */
function AboutTab({ owner, name, shownName }: { owner: boolean; name: string; shownName: string }) {
  const state = useLoaded<ChannelInfo>(async (signal) => {
    const response = await fetch(infoPath(name), { signal });
    if (!response.ok) throw new Error(`info: ${response.status}`);
    return [(await response.json()) as ChannelInfo];
  }, name);
  return (
    <List state={state} empty="">
      {([info]) =>
        hasAbout(info) ? (
          <About name={shownName} info={info} />
        ) : (
          <p className="quiet" data-testid="about-empty">
            {shownName} has not written a bio yet.{" "}
            {owner && <a href="/desk#channel">Add one in your channel settings.</a>}
          </p>
        )
      }
    </List>
  );
}

function Home({
  channel,
  broadcast,
  name,
  live,
  offline,
}: {
  channel: string;
  broadcast: string;
  name: string;
  live: boolean;
  offline: boolean;
}) {
  const home = useChannelHome(channel);
  return (
    <>
      <FeaturedItem broadcast={broadcast} featured={home?.featured ?? null} />
      {offline && <OfflineBanner broadcast={broadcast} name={name} />}
      {live && (
        <p>
          <a className="btn fill" href={watchPage(broadcast)}>
            Watch live
          </a>
        </p>
      )}
      <h2>Recent videos</h2>
      <Videos broadcast={broadcast} limit={4} />
      <TopClips broadcast={broadcast} />
      <RecentCategories broadcast={broadcast} />
      <SuggestedChannels name={name} channels={home?.suggested ?? []} />
    </>
  );
}

/** The home tab of a channel that is not live: its last broadcast, or that it never streamed. */
function OfflineBanner({ broadcast, name }: { broadcast: string; name: string }) {
  const state = useLoaded<Recording>(
    async () => sortRecordings((await pastBroadcasts(broadcast)) ?? [], "recent").slice(0, 1),
    broadcast,
  );
  if (state.kind !== "ready") return null;
  const last = state.items[0];
  const when = last?.started_at ? new Date(last.started_at).toLocaleString() : "earlier";
  return (
    <div className="channel-offline" data-testid="channel-offline">
      <p>
        <strong>{name} is offline.</strong>{" "}
        {last
          ? `Last streamed ${when}, ${formatDuration(last.duration_ms)}.`
          : `${name} has not streamed yet.`}
      </p>
      {last ? (
        <a className="btn fill" href={vodPage(broadcast, last.id)}>
          Watch the last broadcast
        </a>
      ) : (
        <button type="button" className="btn" disabled title="Following is coming">
          Follow
        </button>
      )}
    </div>
  );
}

type Loaded<T> = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; items: T[] };

export function useLoaded<T>(load: (signal: AbortSignal) => Promise<T[]>, key: string): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ kind: "loading" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `load`.
  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "loading" });
    load(controller.signal).then(
      (items) => setState({ kind: "ready", items }),
      () => {
        if (!controller.signal.aborted) setState({ kind: "failed" });
      },
    );
    return () => controller.abort();
  }, [key]);
  return state;
}

export function List<T>({
  state,
  empty,
  children,
}: {
  state: Loaded<T>;
  empty: string;
  children: (items: T[]) => ReactNode;
}) {
  if (state.kind === "loading") return <p className="quiet">Loading…</p>;
  if (state.kind === "failed") return <p className="quiet">Cannot load this list right now.</p>;
  if (state.items.length === 0) return <p className="quiet">{empty}</p>;
  return <>{children(state.items)}</>;
}

const filterLabels: Record<VideoFilter, string> = {
  recent: "Recent",
  popular: "Popular",
  highlights: "Highlights",
};

/** The videos tab: past broadcasts, recent or popular, or highlights, as the address says. */
function VideosTab({
  broadcast,
  sort,
  onSort,
}: {
  broadcast: string;
  sort: VideoFilter;
  onSort: (sort: VideoFilter) => void;
}) {
  return (
    <>
      <nav className="channel-sort" aria-label="Sort videos">
        {(Object.keys(filterLabels) as VideoFilter[]).map((id) => (
          <a
            key={id}
            href={channelPage(broadcast, "videos", id)}
            aria-current={id === sort ? "true" : undefined}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              onSort(id);
            }}
          >
            {filterLabels[id]}
          </a>
        ))}
      </nav>
      {sort === "highlights" ? (
        <HighlightCards broadcast={broadcast} />
      ) : (
        <Videos broadcast={broadcast} sort={sort} />
      )}
    </>
  );
}

export function Videos({
  broadcast,
  limit,
  sort = "recent",
}: {
  broadcast: string;
  limit?: number;
  sort?: VideoSort;
}) {
  const state = useLoaded<Recording>(
    async () => sortRecordings((await pastBroadcasts(broadcast)) ?? [], sort).slice(0, limit),
    `${broadcast}/${limit}/${sort}`,
  );
  return (
    <List state={state} empty="No past broadcasts yet.">
      {(recordings) => (
        <ul className="channel-list cards">
          {recordings.map((recording) => (
            <VideoRow key={recording.id} broadcast={broadcast} recording={recording} />
          ))}
        </ul>
      )}
    </List>
  );
}

/** One past broadcast in a list: the videos tab and the home tab show it the same way. */
function VideoRow({ broadcast, recording }: { broadcast: string; recording: Recording }) {
  const when = recording.started_at
    ? new Date(recording.started_at).toLocaleString()
    : "Past broadcast";
  return (
    <PastCard broadcast={broadcast} item={recording} onChannel>
      <ReportMenu
        target={{ type: "broadcast", id: `${broadcast}/${recording.id}` }}
        subject={`the broadcast of ${when}`}
      />
    </PastCard>
  );
}

const clipSortLabels: Record<ClipSort, string> = { hot: "Hot", top: "Top", recent: "New" };
const windowLabels: Record<ClipWindow, string> = {
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  all: "All time",
};

/**
 * The clips tab: Hot, Top or New within a time window, kept in the address. `filter` is
 * what /api/clips is asked for (a channel or a category) and `href` the address of a view.
 */
export function ClipsTab({
  filter,
  href,
  view,
  onView,
}: {
  filter: Record<string, string>;
  href: (view: ClipView) => string;
  view: ClipView;
  onView?: (view: ClipView) => void;
}) {
  const link = (label: string, next: ClipView, current: boolean) => (
    <a
      key={label}
      href={href(next)}
      aria-current={current ? "true" : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        if (!onView) return;
        event.preventDefault();
        onView(next);
      }}
    >
      {label}
    </a>
  );
  return (
    <>
      <nav className="channel-sort" aria-label="Sort clips">
        {(Object.keys(clipSortLabels) as ClipSort[]).map((id) =>
          link(clipSortLabels[id], { ...view, sort: id }, id === view.sort),
        )}
      </nav>
      <nav className="channel-sort" aria-label="Clips from">
        {clipWindows.map((id) =>
          link(windowLabels[id], { ...view, window: id }, id === view.window),
        )}
      </nav>
      <Clips key={JSON.stringify([filter, view])} filter={filter} view={view} />
    </>
  );
}

/** Browse and tag pages use ordinary links so reload and Back keep the feed. */
export function ClipFeed({ base, tag }: { base: string; tag?: string }) {
  const route = useLocation();
  return (
    <ClipsTab
      filter={tag ? { tag } : {}}
      view={parseClipView(route.search, { sort: "hot", window: "all" })}
      href={({ sort, window }) => `${base}&sort=${sort}&window=${window}`}
    />
  );
}

type FeedPage = { clips: Clip[]; next?: string };
function Clips({ filter, view }: { filter: Record<string, string>; view: ClipView }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1) ?? "";
  const source = `/api/clips?${new URLSearchParams({ ...filter, ...view, limit: "20" })}`;
  const state = useLoaded<FeedPage>(async (signal) => {
    const response = await fetch(
      cursor ? `${source}&cursor=${encodeURIComponent(cursor)}` : source,
      { signal },
    );
    if (!response.ok) throw new Error(`clips: ${response.status}`);
    return [await response.json()];
  }, cursor);
  const page = state.kind === "ready" ? state.items[0] : undefined;
  const next = page?.next;
  return (
    <>
      <WatchQueue source={source} ids={page?.clips.map((clip) => clip.id) ?? []} next={next} />
      {!page ? (
        <p className="quiet">
          {state.kind === "loading" ? "Loading…" : "Cannot load clips right now."}
        </p>
      ) : !page.clips.length ? (
        <p className="quiet">No clips yet.</p>
      ) : (
        <ul className="channel-list cards">
          {page.clips.map((clip) => (
            <ClipCard onChannel={!!filter.channel} key={clip.id} clip={clip} />
          ))}
        </ul>
      )}
      {cursor && (
        <button type="button" onClick={() => setCursors(cursors.slice(0, -1))}>
          Previous
        </button>
      )}
      {next && (
        <button type="button" onClick={() => setCursors([...cursors, next])}>
          Next
        </button>
      )}
    </>
  );
}

/** The channel's four highest voted clips, in feed order. */
function TopClips({ broadcast }: { broadcast: string }) {
  const state = useLoaded<Clip>(async (signal) => {
    const query = new URLSearchParams({
      channel: broadcast,
      sort: "top",
      window: "all",
      limit: String(homeClips),
    });
    const response = await fetch(`/api/clips?${query}`, { signal });
    if (!response.ok) throw new Error(`clips: ${response.status}`);
    return topClips(((await response.json()) as { clips: Clip[] }).clips);
  }, broadcast);
  if (state.kind !== "ready" || state.items.length === 0) return null;
  return (
    <section className="channel-row" aria-labelledby="top-clips" data-testid="top-clips">
      <h2 id="top-clips">Top clips</h2>
      <ul className="channel-list cards">
        {state.items.map((clip) => (
          <ClipCard onChannel key={clip.id} clip={clip} />
        ))}
      </ul>
      <a href={channelPage(broadcast, "clips", "recent", { sort: "top", window: "all" })}>
        View all clips
      </a>
    </section>
  );
}

/** The home tab's categories the channel streamed lately; hidden when its recordings name none. */
function RecentCategories({ broadcast }: { broadcast: string }) {
  const state = useLoaded<string>(
    async () => recentCategories((await pastBroadcasts(broadcast)) ?? []),
    broadcast,
  );
  if (state.kind !== "ready" || state.items.length === 0) return null;
  return (
    <section
      className="channel-row"
      aria-labelledby="recent-categories"
      data-testid="recent-categories"
    >
      <h2 id="recent-categories">Recently streamed categories</h2>
      <ul className="channel-categories">
        {state.items.map((name) => (
          <li key={name}>
            <a className="category-link channel-category" href={categoryPage(name)}>
              {name}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ShareButton() {
  const [copied, setCopied] = useState(false);
  const share = () => {
    void navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <button type="button" className="btn" onClick={share}>
      {copied ? "Link copied" : "Share"}
    </button>
  );
}
