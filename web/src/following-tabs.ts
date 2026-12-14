// The tabs of the Following page: Overview (the page as it was), Live, Videos and Channels. The
// tab is kept in the URL (following.html?tab=videos), as Browse's is (browse-tabs.ts). Without a
// tab, or with one that is not listed, the page is the Overview, so following.html is as before.

import type { Followed } from "./follows.ts";

export const followingTabs = ["overview", "live", "videos", "channels"] as const;
export type FollowingTab = (typeof followingTabs)[number];

export const followingTabLabels: Record<FollowingTab, string> = {
  overview: "Overview",
  live: "Live",
  videos: "Videos",
  channels: "Channels",
};

/** The Overview is the page itself, so its address has no query. */
export const followingPage = "/following.html";

/** The tab named by ?tab=; any other value, or none, is the Overview. */
export function parseFollowingTab(search: string): FollowingTab {
  const tab = new URLSearchParams(search).get("tab") ?? "";
  return (followingTabs as readonly string[]).includes(tab) ? (tab as FollowingTab) : "overview";
}

/** The address of a tab. */
export function followingTabPage(tab: FollowingTab): string {
  return tab === "overview" ? followingPage : `${followingPage}?tab=${tab}`;
}

const byName = (a: Pick<Followed, "name">, b: Pick<Followed, "name">) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/** The Channels tiles: the live channels first, then the rest, each group by name. */
export function tileOrder<T extends Pick<Followed, "name" | "live" | "broadcast">>(
  channels: T[],
): T[] {
  return [...channels].sort(
    (a, b) =>
      Number(b.live) - Number(a.live) || byName(a, b) || a.broadcast.localeCompare(b.broadcast),
  );
}
