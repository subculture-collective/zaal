// The filters above browse cards, shared by the browse page and a category's live tab: language,
// tag and mature streams. The options are those of the channels on offer, and languages are listed
// by name. Clear filters appears once one is set.

import { useMemo, useRef } from "react";
import {
  type Filters,
  filterOptions,
  hasFilters,
  type LanguageNames,
  languageOptions,
  noFilters,
} from "../browse.ts";
import { getMature } from "../preferences.ts";

interface Props {
  /** The channels before filtering, which the options come from. */
  channels: { tags?: string[]; language?: string }[];
  filters: Filters;
  onChange: (next: Filters) => void;
}

/** Language names in the reader's languages; none where the browser cannot name them. */
function readerLanguages(): LanguageNames | undefined {
  try {
    return new Intl.DisplayNames([...navigator.languages], { type: "language" });
  } catch {
    return undefined;
  }
}

export function BrowseFilters({ channels, filters, onChange }: Props) {
  const names = useMemo(readerLanguages, []);
  const first = useRef<HTMLSelectElement>(null);
  const { languages: codes, tags } = filterOptions(channels, filters);
  const languages = languageOptions(codes, names);
  // A viewer who chose to hide mature streams has none to filter, so the preference wins.
  const hidesMature = getMature() === "hide";
  return (
    <fieldset className="browse-filters" aria-label="Filters">
      <label className="browse-sort">
        Language{" "}
        <select
          ref={first}
          value={filters.lang}
          onChange={(event) => onChange({ ...filters, lang: event.target.value })}
        >
          <option value="">Any</option>
          {languages.map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="browse-sort">
        Tag{" "}
        <select
          value={filters.tag}
          onChange={(event) => onChange({ ...filters, tag: event.target.value })}
        >
          <option value="">Any</option>
          {tags.map((tag) => (
            <option key={tag} value={tag}>
              {tag}
            </option>
          ))}
        </select>
      </label>
      {!hidesMature && (
        <label className="browse-sort">
          Mature{" "}
          <select
            value={filters.mature}
            onChange={(event) =>
              onChange({ ...filters, mature: event.target.value as Filters["mature"] })
            }
          >
            <option value="any">Shown</option>
            <option value="hide">Hidden</option>
            <option value="only">Only mature</option>
          </select>
        </label>
      )}
      {hasFilters(filters) && (
        <button
          type="button"
          className="browse-clear"
          onClick={() => {
            // The button goes away, so keyboard focus moves to the first control first.
            first.current?.focus();
            onChange(noFilters);
          }}
        >
          Clear filters
        </button>
      )}
    </fieldset>
  );
}
