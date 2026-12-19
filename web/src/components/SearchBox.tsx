// The top bar's search field with suggestions (#250): channels and categories from GET /api/search
// as the viewer types (debounced, a stale request cancelled), each saying which it is, then a last
// option that searches for the typed text; and recent searches while the field is empty. A combobox: arrows move through the list, Enter opens the highlighted option, Escape
// closes it. With nothing highlighted, Enter submits the form to the search page as before.

import { useEffect, useId, useRef, useState } from "react";
import { bareTerm, type SearchResults } from "../search.ts";
import {
  addRecent,
  clearRecent,
  kindLabels,
  loadRecent,
  maxSuggestions,
  minTerm,
  moveActive,
  recentSuggestions,
  type Suggestion,
  suggestionName,
  suggestions,
  viewerNote,
} from "../suggest.ts";
import { Avatar } from "./Avatar.tsx";

const debounceMs = 200;

type Fetched =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; items: Suggestion[] };

/** An option's words: its label, and what it is (with Live and viewers) or the Recent note. */
function suggestionText(item: Suggestion) {
  return (
    <>
      <span className="search-suggest-label">{item.label}</span>
      {item.kind === "recent" && <span className="search-suggest-note">Recent</span>}
      {(item.kind === "channel" || item.kind === "category") && (
        <span className="search-suggest-meta">
          <span className="search-suggest-kind">{kindLabels[item.kind]}</span>
          {item.live && (
            <span className="search-suggest-live">
              <span aria-hidden="true" className="search-suggest-dot" />
              Live, {viewerNote(item.live.viewers)}
            </span>
          )}
        </span>
      )}
    </>
  );
}

export function SearchBox({ go }: { go: (url: string) => void }) {
  const id = useId();
  const listId = `${id}-list`;
  const root = useRef<HTMLElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [recent, setRecent] = useState<string[]>([]);
  const [fetched, setFetched] = useState<Fetched>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  const term = text.trim();
  const query = bareTerm(term);
  const searching = term.length >= minTerm;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry changes `attempt` to ask again.
  useEffect(() => {
    if (!searching) {
      setFetched({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    setFetched({ status: "loading" });
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/search?${new URLSearchParams({ q: query, limit: String(maxSuggestions) })}`,
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) },
        );
        if (!response.ok) throw new Error(String(response.status));
        const results = (await response.json()) as SearchResults;
        setFetched({ status: "ready", items: suggestions(results, term) });
      } catch {
        if (!controller.signal.aborted) setFetched({ status: "error" });
      }
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, query, searching, attempt]);

  const items: Suggestion[] = searching
    ? fetched.status === "ready"
      ? fetched.items
      : []
    : recentSuggestions(recent);
  const showList = open && items.length > 0;
  const showError = open && searching && fetched.status === "error";
  const expanded = showList;
  const activeId = showList && active >= 0 ? `${id}-opt-${active}` : undefined;

  const show = () => {
    setRecent(loadRecent(localStorage));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setActive(-1);
  };
  const remember = (value: string) => setRecent(addRecent(localStorage, value));
  const choose = (item: Suggestion) => {
    remember(item.kind === "recent" ? item.label : term || item.label);
    close();
    setText("");
    go(item.href);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        close();
      }
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) show();
      setActive(moveActive(active, items.length, event.key));
    } else if (event.key === "Enter" && showList && active >= 0 && items[active]) {
      event.preventDefault();
      choose(items[active]);
    }
  };

  return (
    <search
      className="shell-search"
      ref={root}
      onBlur={(event) => {
        if (!root.current?.contains(event.relatedTarget)) close();
      }}
    >
      <form
        action="/search"
        method="get"
        onSubmit={(event) => {
          event.preventDefault();
          if (term) remember(term);
          close();
          setText("");
          go(`/search?${new URLSearchParams({ q: term })}`);
        }}
      >
        <label className="sr" htmlFor={`${id}-input`}>
          Search Zaal
        </label>
        <input
          id={`${id}-input`}
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          type="search"
          name="q"
          placeholder="Search"
          autoComplete="off"
          enterKeyHint="search"
          value={text}
          onChange={(event) => {
            setText(event.currentTarget.value);
            setActive(-1);
            show();
          }}
          onFocus={show}
          onClick={show}
          onKeyDown={onKeyDown}
        />
      </form>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Keeps the field focused when the list is clicked. */}
      <div
        role="presentation"
        className="search-suggest"
        hidden={!(showList || showError)}
        onMouseDown={(event) => event.preventDefault()}
      >
        {showList && (
          <>
            {!searching && (
              <div className="search-suggest-head">
                <span>Recent searches</span>
                <button
                  type="button"
                  onClick={() => {
                    clearRecent(localStorage);
                    setRecent([]);
                    close();
                  }}
                >
                  Clear
                </button>
              </div>
            )}
            <div
              id={listId}
              role="listbox"
              className="search-suggest-list"
              aria-label={searching ? "Suggestions" : "Recent searches"}
            >
              {items.map((item, i) => (
                // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: The field keeps focus and drives the options by keyboard.
                <div
                  className="search-suggest-option"
                  key={item.key}
                  id={`${id}-opt-${i}`}
                  role="option"
                  aria-label={suggestionName(item)}
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(item)}
                >
                  {item.kind === "channel" && (
                    <Avatar
                      name={item.label}
                      url={item.avatar_url}
                      className="badge suggest-badge"
                    />
                  )}
                  {item.kind === "channel" ? (
                    <span className="search-suggest-text">{suggestionText(item)}</span>
                  ) : (
                    suggestionText(item)
                  )}
                </div>
              ))}
            </div>
          </>
        )}
        {!showList && <div id={listId} role="listbox" aria-label="Suggestions" hidden />}
        {showError && (
          <div className="search-suggest-status" role="alert">
            <span>Cannot load suggestions.</span>
            <button type="button" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </button>
          </div>
        )}
      </div>
    </search>
  );
}
