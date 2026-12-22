// The desk's own search, in its header: sections and single settings as they are typed, from
// desk-search.ts, with no request. Ctrl+/ (Cmd+/ on a Mac) reaches it from anywhere on the desk.
// A combobox like the top bar's (SearchBox.tsx): arrows move through the list, Enter opens the
// highlighted result and focuses its control, Escape closes the list.

import { useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { type Result, searchDesk } from "../desk-search.ts";
import { focusControl } from "../focus-control.ts";
import { moveActive } from "../suggest.ts";

export function DeskSearch({ broadcast }: { broadcast: string }) {
  const id = useId();
  const listId = `${id}-list`;
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const { search } = useLocation();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const results = searchDesk(text);
  const shown = open && text.trim() !== "";
  const apple = /Mac|iPhone|iPad/.test(navigator.platform);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "/" || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
      setOpen(true);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  function choose({ section, controls }: Result) {
    setText("");
    setOpen(false);
    input.current?.blur();
    // The console shows a channel's chat settings when the address names the broadcast.
    if (section.id === "moderation") {
      void navigate(`/moderate?broadcast=${encodeURIComponent(broadcast)}`);
      focusControl(() => document.getElementById("main"), controls);
    } else if (section.href) {
      location.assign(section.href);
    } else {
      void navigate({ search, hash: section.id });
      const panel = () => document.querySelector(`[data-section="${section.id}"]`);
      focusControl(panel, controls);
    }
  }

  return (
    <search className="desk-search" onBlur={() => setOpen(false)}>
      <input
        ref={input}
        type="search"
        role="combobox"
        aria-label="Search the desk"
        aria-expanded={shown && results.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && results[active] ? `${id}-${active}` : undefined}
        aria-keyshortcuts="Control+/ Meta+/"
        placeholder={`Search the desk (${apple ? "⌘" : "Ctrl+"}/)`}
        autoComplete="off"
        value={text}
        onChange={(event) => {
          setText(event.currentTarget.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setOpen(false);
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            const next = moveActive(active, results.length, event.key);
            setActive(next);
            document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
          } else if (event.key === "Enter" && shown && results[active]) {
            event.preventDefault();
            choose(results[active]);
          }
        }}
      />
      <div
        id={listId}
        role="listbox"
        aria-label="Settings and pages"
        className="desk-search-list"
        hidden={!shown || results.length === 0}
      >
        {shown &&
          results.map((result, i) => (
            // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: The field keeps focus and drives the options by keyboard.
            <div
              key={result.key}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              // Keeps the focus in the field, so the list is still there for the click.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(result)}
            >
              {result.label}
              <span className="quiet">
                {result.controls.length ? result.section.label : result.section.group}
              </span>
            </div>
          ))}
      </div>
      {shown && results.length === 0 && (
        <p className="desk-search-none" role="status">
          No setting or page matches “{text.trim()}”.
        </p>
      )}
    </search>
  );
}
