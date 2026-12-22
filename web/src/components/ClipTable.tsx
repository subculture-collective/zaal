// The dashboard's table of clips: the ones made on the channel and the ones the streamer made,
// to filter, sort and delete. controld checks who asks; see control/README.md (Clips).

import { useEffect, useRef, useState } from "react";
import { api } from "../account-api.ts";
import { categoryPage } from "../category.ts";
import { type Clip, clipTitle, deleteClip } from "../clips.ts";
import { formatDuration } from "../past.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";
import "../styles/clip-table.css";

const tabs = { channel: "Clips of my channel", mine: "Clips I made" };
type Tab = keyof typeof tabs;

interface Page {
  /** The query it answers, so a slow reply to an earlier choice is not shown under this one. */
  query: string;
  clips: Clip[];
  next?: string;
}

async function fetchPage(query: string, cursor?: string): Promise<Page> {
  const after = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
  const reply = await api<{ clips?: Clip[]; next?: string }>("GET", `/api/clips?${query}${after}`);
  return { query, clips: reply.clips ?? [], next: reply.next };
}

export function ClipTable({ broadcast }: { broadcast: string }) {
  const [tab, setTab] = useState<Tab>("channel");
  const [range, setRange] = useState("all");
  const [sort, setSort] = useState("new");
  const [page, setPage] = useState<Page>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, attempt] = useAttempt();

  const query = new URLSearchParams({
    ...(tab === "mine" ? { mine: "1" } : { channel: broadcast }),
    window: range,
    sort,
    limit: "50",
  }).toString();

  useEffect(() => {
    let stale = false;
    setSelected(new Set());
    setStatus("");
    void attempt(async () => {
      const first = await fetchPage(query);
      if (!stale) setPage(first);
    });
    return () => {
      stale = true;
    };
  }, [attempt, query]);

  const shown = page?.query === query ? page : undefined;
  const clips = shown?.clips ?? [];
  const chosen = clips.filter((clip) => selected.has(clip.id));

  async function showMore() {
    if (!shown?.next) return;
    const { next } = shown;
    setBusy(true);
    await attempt(async () => {
      const more = await fetchPage(query, next);
      setPage((before) => {
        if (before?.query !== query) return before;
        // A clip whose views grew meanwhile can come round again.
        const ids = new Set(before.clips.map((clip) => clip.id));
        const added = more.clips.filter((clip) => !ids.has(clip.id));
        return { query, clips: [...before.clips, ...added], next: more.next };
      });
    });
    setBusy(false);
  }

  async function remove(doomed: Clip[]) {
    setBusy(true);
    setStatus("");
    await attempt(async () => {
      const gone = new Set<string>();
      let failure: unknown;
      for (const clip of doomed) {
        try {
          await deleteClip(clip.id);
          gone.add(clip.id);
        } catch (refused) {
          failure = refused;
        }
      }
      setPage(
        (before) => before && { ...before, clips: before.clips.filter((c) => !gone.has(c.id)) },
      );
      setSelected((before) => new Set([...before].filter((id) => !gone.has(id))));
      if (gone.size) setStatus(gone.size === 1 ? "Clip deleted." : `${gone.size} clips deleted.`);
      if (failure) throw failure;
    });
    setBusy(false);
  }

  function select(ids: string[], on: boolean) {
    setSelected((before) => {
      const after = new Set(before);
      for (const id of ids) on ? after.add(id) : after.delete(id);
      return after;
    });
  }

  return (
    <section aria-labelledby="clip-table-title" className="clip-table">
      <h2 id="clip-table-title">Clips</h2>
      <div role="tablist" aria-label="Which clips" className="clip-table-tabs">
        {(Object.keys(tabs) as Tab[]).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            disabled={busy}
            onClick={() => setTab(id)}
          >
            {tabs[id]}
          </button>
        ))}
      </div>
      <div className="field-row">
        <label>
          Time range
          <select value={range} disabled={busy} onChange={(event) => setRange(event.target.value)}>
            <option value="24h">Last 24 hours</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="all">All time</option>
          </select>
        </label>
        <label>
          Sort by
          <select value={sort} disabled={busy} onChange={(event) => setSort(event.target.value)}>
            <option value="new">Date</option>
            <option value="views">Views</option>
          </select>
        </label>
      </div>
      <div role="tabpanel" aria-label={tabs[tab]}>
        {!shown && !error && <p>Loading clips…</p>}
        {shown && clips.length === 0 && <p>No clips here.</p>}
        {clips.length > 0 && (
          <div className="clip-table-scroll">
            <table aria-label={tabs[tab]}>
              <thead>
                <tr>
                  <th scope="col">
                    <input
                      type="checkbox"
                      aria-label="Select all clips"
                      disabled={busy}
                      checked={chosen.length === clips.length}
                      onChange={(event) =>
                        select(
                          clips.map((clip) => clip.id),
                          event.target.checked,
                        )
                      }
                    />
                  </th>
                  <th scope="col">Clip</th>
                  <th scope="col">Title</th>
                  <th scope="col">Category</th>
                  <th scope="col">Maker</th>
                  <th scope="col">Date</th>
                  <th scope="col" className="clip-views">
                    Views
                  </th>
                </tr>
              </thead>
              <tbody>
                {clips.map((clip) => (
                  <tr key={clip.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Select ${clipTitle(clip)}`}
                        disabled={busy}
                        checked={selected.has(clip.id)}
                        onChange={(event) => select([clip.id], event.target.checked)}
                      />
                    </td>
                    <td>
                      <span className="clip-thumb">
                        {clip.poster && <img src={clip.poster} alt="" loading="lazy" />}
                        <span className="mono">{formatDuration(clip.duration_ms)}</span>
                      </span>
                    </td>
                    <td className="clip-name">
                      <a href={clip.page}>{clipTitle(clip)}</a>
                    </td>
                    <td>
                      {clip.category ? (
                        <a href={categoryPage(clip.category)}>{clip.category}</a>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>{clip.by}</td>
                    <td>{new Date(clip.created_at).toLocaleDateString()}</td>
                    <td className="clip-views">{clip.views}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="clip-actions">
        {clips.length > 0 && (
          <button
            type="button"
            className="btn"
            disabled={busy || chosen.length === 0}
            onClick={() => setConfirming(true)}
          >
            Delete selected ({chosen.length})
          </button>
        )}
        {shown?.next && (
          <button type="button" className="btn" disabled={busy} onClick={showMore}>
            Show more
          </button>
        )}
      </div>
      <p role="status">{status}</p>
      <FormError message={error} />
      {confirming && (
        <ConfirmDelete
          count={chosen.length}
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            void remove(chosen);
          }}
        />
      )}
    </section>
  );
}

function ConfirmDelete({
  count,
  onConfirm,
  onClose,
}: {
  count: number;
  onConfirm: () => void;
  onClose: () => void;
}) {
  // A modal dialog: Escape and Cancel close it, and the browser gives the focus back.
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  const one = count === 1;
  return (
    <dialog
      ref={dialog}
      className="clip-table-dialog"
      aria-labelledby="clip-delete-heading"
      onClose={onClose}
    >
      <h2 id="clip-delete-heading">{one ? "Delete this clip?" : `Delete ${count} clips?`}</h2>
      <p>{one ? "Its link stops working." : "Their links stop working."} This cannot be undone.</p>
      <div className="clip-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn fill" onClick={onConfirm}>
          Delete {one ? "clip" : "clips"}
        </button>
      </div>
    </dialog>
  );
}
