// Browse opens on Categories, with tabs for Live channels and Clips. The tab is kept in the URL
// (directory.html?tab=live). A link from before the tabs carries a sort or filter and no tab, and
// those parameters only mean something on the live list, so such a link opens Live channels.

import { browsePage, browseQuery, type Filters, noFilters, type Sort } from "./browse.ts";
import { categorySlug } from "./category.ts";

export const browseTabs = ["categories", "live", "clips"] as const;
export type BrowseTab = (typeof browseTabs)[number];

/** The query parameters that belong to the live list; add a new sort or filter parameter here. */
const liveParameters = ["sort", "lang", "tag", "mature"];

/** Categories are the Browse page itself, so their address has no query. */
export const categoriesPage = "/directory.html";

/** The tab named by ?tab=; without one, Live channels when the query has a live parameter. */
export function parseBrowseTab(search: string): BrowseTab {
  const query = new URLSearchParams(search);
  const tab = query.get("tab");
  if ((browseTabs as readonly string[]).includes(tab ?? "")) return tab as BrowseTab;
  return liveParameters.some((key) => query.has(key)) ? "live" : "categories";
}

/**
 * The page address of the live list. With a sort or filter chosen, those say it is the live list;
 * without any, it needs ?tab=live, because the bare address is Categories.
 */
export function livePage(sort: Sort = "viewers", filters: Filters = noFilters): string {
  return browseQuery(sort, filters).size ? browsePage(sort, filters) : `${categoriesPage}?tab=live`;
}

/** The address of a tab, with nothing chosen on it. */
export function browseTabPage(tab: BrowseTab): string {
  if (tab === "clips") return `${categoriesPage}?tab=clips`;
  return tab === "live" ? livePage() : categoriesPage;
}

interface Listed {
  /** Missing from an older control plane, and empty when the streamer has not set one. */
  category?: string;
  viewers: number;
}

export interface CategoryTile {
  /** As the most watched live channel in it spells it. */
  name: string;
  slug: string;
  viewers: number;
  channels: number;
}

/**
 * One tile per category that has a live channel, most watched first, ties by name. Spellings that
 * differ in case, spacing or hyphens are one category, as controld's GET /api/categories and the
 * category page see them; a channel with no category is left out.
 */
export function categoryTiles(channels: Listed[]): CategoryTile[] {
  const tiles = new Map<string, CategoryTile & { top: number }>();
  for (const { category = "", viewers } of channels) {
    const slug = categorySlug(category);
    if (!slug) continue;
    const tile = tiles.get(slug) ?? { name: "", slug, viewers: 0, channels: 0, top: -1 };
    tile.viewers += viewers;
    tile.channels += 1;
    // The most watched channel names the category; of equals, the spelling that sorts first.
    const spelling = category.trim().replace(/\s+/g, " ");
    if (viewers > tile.top || (viewers === tile.top && spelling < tile.name)) {
      tile.top = viewers;
      tile.name = spelling;
    }
    tiles.set(slug, tile);
  }
  return [...tiles.values()]
    .map(({ top: _top, ...tile }) => tile)
    .sort((a, b) => b.viewers - a.viewers || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
