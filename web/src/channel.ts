// The address of a channel's page is /@<channel>. The channel is the broadcast name without its
// ".hang" ending, so `alice.hang` is channel `alice`. The old channel.html address is accepted
// while existing links move to the shorter form.

export const tabs = ["home", "videos", "clips", "about"] as const;
export type Tab = (typeof tabs)[number];
export type VideoSort = "recent" | "popular";
/** What the videos tab lists: past broadcasts in one of two orders, or the highlights. */
export type VideoFilter = VideoSort | "highlights";
export type ClipSort = "recent" | "top" | "hot";
export const clipWindows = ["all", "24h", "7d", "30d"] as const;
export type ClipWindow = (typeof clipWindows)[number];
/** How the clips tab lists clips; the default is recent, of all time. */
export type ClipView = { sort: ClipSort; window: ClipWindow };

import { watchAddress } from "./watch-url.ts";

/** The channel name of a broadcast: `alice.hang` is `alice`. */
export function channelOf(broadcast: string): string {
  return broadcast.replace(/\.hang$/, "");
}

/** Watch the full broadcast, including any rendition path. */
export function watchPage(broadcast: string): string {
  return watchAddress({ broadcast });
}

/** The broadcast a channel streams on. */
export function broadcastOf(channel: string): string {
  return `${channel.toLowerCase()}.hang`;
}

/**
 * The page of a channel, optionally on one tab; home is the default and is left out. The videos
 * tab keeps its sort or filter too, unless it is the default, recent.
 */
export function channelPage(
  broadcast: string,
  tab: Tab = "home",
  sort: VideoFilter = "recent",
  clips: ClipView = { sort: "recent", window: "all" },
): string {
  const query = new URLSearchParams();
  if (tab !== "home") query.set("tab", tab);
  if (tab === "videos" && sort === "popular") query.set("sort", sort);
  if (tab === "videos" && sort === "highlights") query.set("filter", sort);
  if (tab === "clips") clipViewQuery(query, clips);
  const channel = encodeURIComponent(channelOf(broadcast));
  return query.size ? `/@${channel}?${query}` : `/@${channel}`;
}

export type ChannelPlace = {
  name: string;
  tab: Tab;
  sort: VideoFilter;
  clips: ClipView;
};

/** Reads a clean or legacy channel address. Unknown tabs and sorts use their defaults. */
export function parseChannelLocation(pathname: string, search: string): ChannelPlace {
  const query = new URLSearchParams(search);
  const tab = query.get("tab");
  let name = query.get("name") ?? "";
  if (pathname.startsWith("/@")) {
    const candidate = pathname.slice(2);
    if (!candidate.includes("/")) {
      try {
        name = decodeURIComponent(candidate);
      } catch {
        name = "";
      }
    }
  }
  return {
    name: name.trim(),
    tab: (tabs as readonly string[]).includes(tab ?? "") ? (tab as Tab) : "home",
    sort:
      query.get("filter") === "highlights"
        ? "highlights"
        : query.get("sort") === "popular"
          ? "popular"
          : "recent",
    clips: parseClipView(search),
  };
}

/** Reads the legacy query form of a channel address. */
export function parseChannelQuery(search: string): ChannelPlace {
  return parseChannelLocation("/channel.html", search);
}

/** Where a clips tab starts without a choice in the address: the channel page's default. */
export const channelClips: ClipView = { sort: "recent", window: "all" };

/** Reads the clips tab's sort and time window from a query string; unknown ones are `fallback`. */
export function parseClipView(search: string, fallback: ClipView = channelClips): ClipView {
  const query = new URLSearchParams(search);
  const sort = query.get("sort");
  return {
    sort:
      sort === "new"
        ? "recent"
        : sort === "top" || sort === "recent" || sort === "hot"
          ? sort
          : fallback.sort,
    window: clipWindows.find((id) => id === query.get("window")) ?? fallback.window,
  };
}

/** Adds a clips view to an address's query; what equals `fallback` is left out. */
export function clipViewQuery(
  query: URLSearchParams,
  clips: ClipView,
  fallback: ClipView = channelClips,
): void {
  if (clips.sort !== fallback.sort) query.set("sort", clips.sort);
  if (clips.window !== fallback.window) query.set("window", clips.window);
}
