// The Live controls section in the layout the streamer chose (#773). A menu opens a saved layout
// or a preset; Edit layout adds, removes, reorders and resizes the panels on the desk itself, and
// nothing is kept until Save. Layouts are stored on the server for the account (control/layout),
// so they follow it to any device. The model is desk-layout.ts.
//
// Panels a layout does not show are not mounted. Those it shows keep their place in React by
// their ID, so moving or resizing one keeps what is typed into it.

import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import {
  addPanel,
  choices,
  choose,
  EMPTY,
  freeName,
  hidden,
  type Layout,
  type LayoutDoc,
  MAX_WIDTH,
  MIN_WIDTH,
  movePanel,
  openLayout,
  PANELS,
  type PanelId,
  type Place,
  PRESETS,
  remove,
  removePanel,
  reset,
  resizePanel,
  save,
  tidyDoc,
  widthAt,
  widthLabel,
} from "../desk-layout.ts";
import "../styles/desk-layout.css";

const PATH = "/api/desk/layouts";

/** A layout being edited. It has an ID once it is saved; a new one gets its ID at Save. */
interface Draft {
  id?: string;
  name: string;
  base: Layout["base"];
  panels: Place[];
}

export function DeskLayout({ panels }: { panels: Record<PanelId, ReactNode> }) {
  const [doc, setDoc] = useState<LayoutDoc>(EMPTY);
  const [ready, setReady] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api<unknown>("GET", PATH)
      .then((reply) => live && setDoc(tidyDoc(reply)))
      // Standard still shows; saving tries the server again.
      .catch(() => live && setStatus("Could not load your saved layouts."))
      .finally(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, []);

  const open = openLayout(doc);
  const shown = draft?.panels ?? open.panels;

  /** Stores the whole document, and shows it only once the server has it. */
  async function store(next: LayoutDoc, done: string): Promise<boolean> {
    setBusy(true);
    try {
      await api("PUT", PATH, next);
      setDoc(next);
      setStatus(done);
      return true;
    } catch (error) {
      setStatus(`Could not save the layout: ${messageOf(error)}`);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function edit() {
    setDeleting(false);
    setStatus("");
    setDraft(
      open.saved
        ? { ...open.saved }
        : { name: freeName(doc, `My ${open.name}`), base: open.base, panels: open.panels },
    );
  }

  function create() {
    setDeleting(false);
    setStatus("");
    setDraft({ name: freeName(doc, "New layout"), base: open.base, panels: open.panels });
  }

  async function commit() {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) {
      setStatus("Give the layout a name.");
      return;
    }
    const layout: Layout = { ...draft, name, id: draft.id ?? `l-${Date.now().toString(36)}` };
    if (await store(save(doc, layout), `Saved ${name}.`)) setDraft(undefined);
  }

  const change = (panels: Place[]) => draft && setDraft({ ...draft, panels });
  const { saved, presets } = choices(doc);

  return (
    <div className="desk-layout">
      {draft ? (
        <EditBar
          draft={draft}
          busy={busy}
          onName={(name) => setDraft({ ...draft, name })}
          onAdd={(id) => change(addPanel(draft.panels, id))}
          onCancel={() => {
            setDraft(undefined);
            setStatus("");
          }}
          onSave={commit}
        />
      ) : (
        <div className="desk-layout-bar">
          <label>
            Layout
            <select
              value={doc.active}
              disabled={!ready || busy}
              onChange={(event) => {
                setDeleting(false);
                // Open it at once; if the server is not reached, the status says so.
                const next = choose(doc, event.target.value);
                setDoc(next);
                void store(next, "");
              }}
            >
              {saved.length > 0 && (
                <optgroup label="Your layouts">
                  {saved.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Presets">
                {presets.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          <button className="btn" type="button" disabled={!ready} onClick={edit}>
            Edit layout
          </button>
          <button className="btn" type="button" disabled={!ready} onClick={create}>
            New layout
          </button>
          {open.saved && (
            <>
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() =>
                  open.saved &&
                  void store(
                    reset(doc, open.saved.id),
                    `${open.name} is back to ${PRESETS[open.base].name}.`,
                  )
                }
              >
                Reset to {PRESETS[open.base].name}
              </button>
              {deleting ? (
                <span className="desk-layout-confirm">
                  Delete {open.name}?
                  <button
                    className="btn"
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      open.saved &&
                      void store(remove(doc, open.saved.id), `Deleted ${open.name}.`).then(() =>
                        setDeleting(false),
                      )
                    }
                  >
                    Delete
                  </button>
                  <button className="btn" type="button" onClick={() => setDeleting(false)}>
                    Keep
                  </button>
                </span>
              ) : (
                <button className="btn" type="button" onClick={() => setDeleting(true)}>
                  Delete layout
                </button>
              )}
            </>
          )}
        </div>
      )}
      <p className="desk-layout-status" role="status">
        {status}
      </p>
      <div className="producer desk-grid" data-editing={draft ? true : undefined}>
        {shown.map((place, index) => (
          <div
            key={place.id}
            className="desk-panel"
            style={{ "--span": place.width } as CSSProperties}
          >
            {draft && (
              <PanelBar
                place={place}
                first={index === 0}
                last={index === shown.length - 1}
                onMove={(step) => change(movePanel(draft.panels, place.id, step))}
                onWidth={(width) => change(resizePanel(draft.panels, place.id, width))}
                onRemove={() => change(removePanel(draft.panels, place.id))}
              />
            )}
            {panels[place.id]}
          </div>
        ))}
        {shown.length === 0 && <p className="quiet">This layout has no panels. Add one above.</p>}
      </div>
    </div>
  );
}

interface EditBarProps {
  draft: Draft;
  busy: boolean;
  onName: (name: string) => void;
  onAdd: (id: PanelId) => void;
  onCancel: () => void;
  onSave: () => void;
}

/** The layout's name, the panels it can add, and Cancel and Save. */
function EditBar({ draft, busy, onName, onAdd, onCancel, onSave }: EditBarProps) {
  const left = hidden(draft.panels);
  const [adding, setAdding] = useState<PanelId | "">("");
  const pick = left.includes(adding as PanelId) ? (adding as PanelId) : left[0];
  return (
    <form
      className="desk-layout-bar"
      aria-label="Edit layout"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <label>
        Layout name
        <input
          value={draft.name}
          maxLength={40}
          required
          onChange={(event) => onName(event.target.value)}
        />
      </label>
      <label>
        Add a panel
        <select
          value={pick ?? ""}
          disabled={!left.length}
          onChange={(event) => setAdding(event.target.value as PanelId)}
        >
          {left.length ? (
            left.map((id) => (
              <option key={id} value={id}>
                {PANELS[id]}
              </option>
            ))
          ) : (
            <option value="">Every panel is shown</option>
          )}
        </select>
      </label>
      <button className="btn" type="button" disabled={!pick} onClick={() => pick && onAdd(pick)}>
        Add
      </button>
      <span className="desk-layout-actions">
        <button className="btn" type="button" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn fill" type="submit" disabled={busy}>
          Save
        </button>
      </span>
    </form>
  );
}

interface PanelBarProps {
  place: Place;
  first: boolean;
  last: boolean;
  onMove: (step: number) => void;
  onWidth: (width: number) => void;
  onRemove: () => void;
}

/** A panel's controls while editing. The width handle is a slider: arrows, Home and End, or drag. */
function PanelBar({ place, first, last, onMove, onWidth, onRemove }: PanelBarProps) {
  const name = PANELS[place.id];
  function key(event: KeyboardEvent) {
    const next = {
      ArrowLeft: place.width - 1,
      ArrowDown: place.width - 1,
      ArrowRight: place.width + 1,
      ArrowUp: place.width + 1,
      Home: MIN_WIDTH,
      End: MAX_WIDTH,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onWidth(next);
  }
  return (
    <div className="desk-panel-bar">
      <strong>{name}</strong>
      <button
        className="btn"
        type="button"
        disabled={first}
        aria-label={`Move ${name} earlier`}
        onClick={() => onMove(-1)}
      >
        Earlier
      </button>
      <button
        className="btn"
        type="button"
        disabled={last}
        aria-label={`Move ${name} later`}
        onClick={() => onMove(1)}
      >
        Later
      </button>
      <button className="btn" type="button" aria-label={`Remove ${name}`} onClick={onRemove}>
        Remove
      </button>
      {/* Dragging measures from the panel's own left edge against the whole desk's width. */}
      <div
        className="desk-panel-width"
        role="slider"
        tabIndex={0}
        aria-label={`Width of ${name}`}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={place.width}
        aria-valuetext={widthLabel(place.width)}
        onKeyDown={key}
        onPointerDown={(event) => {
          const handle = event.currentTarget;
          const panel = handle.closest(".desk-panel")?.getBoundingClientRect();
          const desk = handle.closest(".desk-grid")?.getBoundingClientRect();
          if (!panel || !desk) return;
          handle.setPointerCapture(event.pointerId);
          const move = (e: PointerEvent) => onWidth(widthAt(e.clientX, panel.left, desk.width));
          const stop = () => {
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", stop);
            handle.removeEventListener("pointercancel", stop);
          };
          handle.addEventListener("pointermove", move);
          handle.addEventListener("pointerup", stop);
          handle.addEventListener("pointercancel", stop);
        }}
      >
        {widthLabel(place.width)}
      </div>
    </div>
  );
}
