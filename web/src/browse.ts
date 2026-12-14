// What the browse page shows: live channels sorted by viewers (high to low or low to high) or by
// when they started, in pages of cards that grow as the viewer scrolls. The sort and the filters are kept in the URL as ?sort=, ?lang=,
// ?tag= and ?mature=, so a view can be shared.

/** viewers is the default, high to low; recent is the newest stream first. */
export const sorts = ["viewers", "viewers-low", "recent"] as const;
export type Sort = (typeof sorts)[number];

export const sortLabels: Record<Sort, string> = {
  viewers: "Viewers (high to low)",
  "viewers-low": "Viewers (low to high)",
  recent: "Recently started",
};

/** Cards shown at first, and added by each scroll to the end or press of "Load more". */
export const pageSize = 24;

interface Sortable {
  broadcast: string;
  viewers: number;
  /** An ISO 8601 time; missing from an older control plane. */
  started_at?: string;
}

/** A sort by name; viewers is the default, and an unknown sort is viewers. */
export function asSort(sort: string | null | undefined): Sort {
  return (sorts as readonly string[]).includes(sort ?? "") ? (sort as Sort) : "viewers";
}

/** Reads the sort from a query string; viewers is the default, and an unknown sort is viewers. */
export function parseSort(search: string): Sort {
  return asSort(new URLSearchParams(search).get("sort"));
}

/** What narrows the list: a language code, a tag, and mature streams left out or the only ones. */
export interface Filters {
  /** An ISO 639 code, lower case; empty is any language. */
  lang: string;
  /** Lower case; empty is any tag. */
  tag: string;
  mature: "any" | "hide" | "only";
}

export const noFilters: Filters = { lang: "", tag: "", mature: "any" };

/** Whether a language, tag or mature filter is set. */
export function hasFilters(filters: Filters): boolean {
  return !!filters.lang || !!filters.tag || filters.mature !== "any";
}

/** Reads the filters from a query string; an unknown mature value is any. */
export function parseFilters(search: string): Filters {
  const query = new URLSearchParams(search);
  const mature = query.get("mature");
  return {
    lang: (query.get("lang") ?? "").trim().toLowerCase(),
    tag: (query.get("tag") ?? "").trim().toLowerCase(),
    mature: mature === "hide" || mature === "only" ? mature : "any",
  };
}

/** The query parameters of a sort and filters, leaving out the defaults. */
export function browseQuery(sort: Sort, filters: Filters = noFilters): URLSearchParams {
  const query = new URLSearchParams();
  if (sort !== "viewers") query.set("sort", sort);
  if (filters.lang) query.set("lang", filters.lang);
  if (filters.tag) query.set("tag", filters.tag);
  if (filters.mature !== "any") query.set("mature", filters.mature);
  return query;
}

/** The page address of a sort and filters; viewers and no filters are the default, left out. */
export function browsePage(sort: Sort, filters: Filters = noFilters): string {
  const query = browseQuery(sort, filters).toString();
  return query ? `/directory.html?${query}` : "/directory.html";
}

interface Filterable {
  tags?: string[];
  language?: string;
  mature?: boolean;
}

/** The channels that match every filter chosen; tags and languages match without case. */
export function filterChannels<T extends Filterable>(channels: T[], filters: Filters): T[] {
  return channels.filter(
    (c) =>
      (!filters.lang || (c.language ?? "").toLowerCase() === filters.lang) &&
      (!filters.tag || (c.tags ?? []).some((t) => t.toLowerCase() === filters.tag)) &&
      (filters.mature === "any" || (filters.mature === "only") === !!c.mature),
  );
}

/** The languages and tags to choose from: those of the channels, and any already chosen. */
export function filterOptions(
  channels: Filterable[],
  filters: Filters,
): { languages: string[]; tags: string[] } {
  const languages = new Set(filters.lang ? [filters.lang] : []);
  const tags = new Set(filters.tag ? [filters.tag] : []);
  for (const c of channels) {
    if (c.language) languages.add(c.language.toLowerCase());
    for (const t of c.tags ?? []) tags.add(t.toLowerCase());
  }
  return { languages: [...languages].sort(), tags: [...tags].sort() };
}

/** What `Intl.DisplayNames` offers; passed in so a test can stand in for it. */
export interface LanguageNames {
  of(code: string): string | undefined;
}

/** A language's name as the reader's language spells it; the code when it has no name. */
export function languageName(code: string, names?: LanguageNames): string {
  try {
    return names?.of(code) || code;
  } catch {
    // Intl.DisplayNames throws on a code that is not a well-formed language tag.
    return code;
  }
}

/** The language codes with their names, listed by name; ties by code. */
export function languageOptions(
  codes: string[],
  names?: LanguageNames,
): { code: string; name: string }[] {
  return codes
    .map((code) => ({ code, name: languageName(code, names) }))
    .sort(
      (a, b) => a.name.localeCompare(b.name) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
    );
}

function startedAt(channel: Sortable): number {
  const time = Date.parse(channel.started_at ?? "");
  return Number.isNaN(time) ? 0 : time;
}

/** The channels most watched first, least watched first, or newest stream first; ties go by broadcast. */
export function sortChannels<T extends Sortable>(channels: T[], sort: Sort): T[] {
  return channels.toSorted((a, b) => {
    const order =
      sort === "recent"
        ? startedAt(b) - startedAt(a)
        : sort === "viewers-low"
          ? a.viewers - b.viewers
          : b.viewers - a.viewers;
    return order || (a.broadcast < b.broadcast ? -1 : a.broadcast > b.broadcast ? 1 : 0);
  });
}
