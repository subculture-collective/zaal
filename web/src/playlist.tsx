import { type FormEvent, StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MAX_TITLE } from "./clips.ts";
import { ShareControl } from "./components/ShareControl.tsx";
import { Shell } from "./components/Shell.tsx";
import { WatchQueue } from "./components/WatchQueue.tsx";
import type { PlaylistItem as Item } from "./watch-queue.ts";
import "./styles/playlist.css";

type Playlist = {
  id: string;
  title: string;
  visibility: string;
  owner: boolean;
  editor: boolean;
  editors?: string[];
  signed_in: boolean;
  liked: boolean;
  likes: number;
  items?: Item[];
};
type Index = { playlists: Playlist[]; signed_in: boolean };
const params = new URLSearchParams(location.search);
const id = params.get("id");
const path = id ? `/api/playlists/${encodeURIComponent(id)}` : "/api/playlists";
function link(key: string) {
  const query = new URLSearchParams({ id: key });
  const clip = params.get("clip");
  if (clip) query.set("clip", clip);
  return `/playlist.html?${query}`;
}

function moment(item: Item) {
  const query = new URLSearchParams({
    broadcast: item.broadcast,
    recording: item.recording ?? "",
    t: String(item.start_ms / 1000),
    end: String(item.end_ms / 1000),
  });
  return `/?${query}`;
}

function PlaylistPage() {
  const [index, setIndex] = useState<Index>();
  const [list, setList] = useState<Playlist>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (signal?: AbortSignal) => {
    const res = await fetch(path, { signal });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    if (id) setList(data);
    else setIndex(data);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch((e: Error) => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [load]);

  async function change(method: string, suffix = "", body?: object) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(path + suffix, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      if (!id) location.assign(link(data.id));
      else if (method === "DELETE" && !suffix) location.assign("/playlist.html");
      else {
        if (suffix === "/items") history.replaceState(null, "", `/playlist.html?id=${id}`);
        await load();
      }
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    try {
      const url = new URL(String(data.get("link")), location.origin);
      if (url.origin !== location.origin) throw new Error("Use a Zaal link from this site.");
      const clip = url.searchParams.get("id");
      let body: object;
      if (url.pathname === "/clip.html" && clip) body = { clip_id: clip };
      else if (["/", "/vod.html"].includes(url.pathname) && url.searchParams.has("recording")) {
        const start = Number(data.get("start") || url.searchParams.get("t"));
        const end = Number(data.get("end") || url.searchParams.get("end"));
        if (!(end > start)) throw new Error("Enter an end time after the start.");
        body = {
          broadcast: url.searchParams.get("broadcast"),
          recording: url.searchParams.get("recording"),
          start_ms: Math.round(start * 1000),
          end_ms: Math.round(end * 1000),
        };
      } else throw new Error("Paste a clip or recording link.");
      if (await change("POST", "/items", body)) {
        form.reset();
        const field = form.elements.namedItem("link") as HTMLInputElement;
        field.value = "";
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function editorPath(name: string) {
    return `/editors/${encodeURIComponent(name)}`;
  }
  const editors = list?.editors ?? [];
  const canEdit = list?.owner || list?.editor;
  const items = list?.items ?? [];
  return (
    <Shell>
      <div className="playlists">
        {id && <a href="/playlist.html">All playlists</a>}
        <h1>{list?.title ?? "Playlists"}</h1>
        {list && <WatchQueue source={path} ids={items.map((item) => String(item.id))} />}
        {error && <p role="alert">{error}</p>}
        {index && !index.signed_in && <a href="/account.html">Sign in to create a playlist</a>}
        {(index?.signed_in || list?.owner) && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void change(
                id ? "PATCH" : "POST",
                "",
                Object.fromEntries(new FormData(e.currentTarget)),
              );
            }}
          >
            <label>
              Playlist title
              <input required maxLength={MAX_TITLE} name="title" defaultValue={list?.title} />
            </label>
            <label>
              Visibility
              <select name="visibility" defaultValue={list?.visibility ?? "private"}>
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
              </select>
            </label>
            <button className="btn" disabled={busy} type="submit">
              {id ? "Save changes" : "Create playlist"}
            </button>
            {list && (
              <button
                className="btn"
                disabled={busy}
                type="button"
                onClick={() => {
                  if (confirm("Delete this playlist?")) void change("DELETE");
                }}
              >
                Delete playlist
              </button>
            )}
          </form>
        )}
        {index && (
          <>
            {params.has("clip") && (
              <p>Choose a playlist you can edit or create one, then add the clip.</p>
            )}
            {[true, false].map(
              (owner) =>
                (owner ? index.signed_in : true) && (
                  <section key={String(owner)}>
                    <h2>{owner ? "My playlists" : "Public playlists"}</h2>
                    <ul>
                      {index.playlists
                        .filter((p) => (p.owner || p.editor) === owner)
                        .map((p) => (
                          <li key={p.id}>
                            <a href={owner ? link(p.id) : `/playlist.html?id=${p.id}`}>{p.title}</a>{" "}
                            {p.visibility}
                            {p.editor && " · Editor"}
                          </li>
                        ))}
                    </ul>
                  </section>
                ),
            )}
          </>
        )}
        {list && (
          <>
            <p>
              {list.visibility === "private" ? (
                "Only the owner and invited editors can see this playlist."
              ) : (
                <ShareControl
                  url={() => new URL(`/playlist.html?id=${list.id}`, location.origin).href}
                  label="Copy playlist link"
                  title={list.title}
                />
              )}
            </p>
            <p>
              {list.likes} {list.likes === 1 ? "like" : "likes"}{" "}
              {list.signed_in ? (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  aria-pressed={list.liked}
                  onClick={() => change(list.liked ? "DELETE" : "PUT", "/like")}
                >
                  {list.liked ? "Unlike" : "Like"}
                </button>
              ) : (
                <a href="/account.html">Sign in to like this playlist</a>
              )}
            </p>
            {list.owner && (
              <section>
                <h2>Editors ({editors.length}/10)</h2>
                <p>Editors can add, move and remove items, including on private playlists.</p>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    const name = String(new FormData(form).get("editor")).trim();
                    if (name && (await change("PUT", editorPath(name)))) form.reset();
                  }}
                >
                  <label>
                    Editor name
                    <input required name="editor" />
                  </label>
                  <button type="submit" className="btn" disabled={busy || editors.length >= 10}>
                    Invite editor
                  </button>
                </form>
                <ul>
                  {editors.map((name) => (
                    <li key={name}>
                      {name}{" "}
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        aria-label={`Remove editor ${name}`}
                        onClick={() => change("DELETE", editorPath(name))}
                      >
                        Remove editor
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {canEdit && (
              <form onSubmit={add}>
                <label>
                  Clip or recording link
                  <input
                    name="link"
                    required
                    defaultValue={params.has("clip") ? `/clip.html?id=${params.get("clip")}` : ""}
                  />
                </label>
                <label>
                  Start (seconds)
                  <input
                    type="number"
                    name="start"
                    min="0"
                    step="0.001"
                    placeholder="From link or 0"
                  />
                </label>
                <label>
                  End (seconds)
                  <input
                    type="number"
                    name="end"
                    min="0"
                    step="0.001"
                    placeholder="For recordings"
                  />
                </label>
                <button type="submit" className="btn" disabled={busy || items.length >= 500}>
                  Add item
                </button>
              </form>
            )}
            <h2>{items.length} of 500 items</h2>
            <ol>
              {items.map((item, i) => (
                <li key={item.id}>
                  <a href={item.clip_id ? `/clip.html?id=${item.clip_id}` : moment(item)}>
                    {item.clip_id
                      ? item.title || `Clip from ${item.broadcast}`
                      : `${item.broadcast} · ${item.start_ms / 1000}–${item.end_ms / 1000}s`}
                  </a>
                  {canEdit && (
                    <span>
                      {["up", "down"].map((direction) => (
                        <button
                          className="btn"
                          key={direction}
                          type="button"
                          disabled={busy || (direction === "up" ? i === 0 : i === items.length - 1)}
                          onClick={() => change("PATCH", `/items/${item.id}`, { direction })}
                        >
                          Move {direction}
                        </button>
                      ))}
                      <button
                        className="btn"
                        type="button"
                        disabled={busy}
                        onClick={() => change("DELETE", `/items/${item.id}`)}
                      >
                        Remove
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </Shell>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("page has no root");
createRoot(root).render(
  <StrictMode>
    <PlaylistPage />
  </StrictMode>,
);
