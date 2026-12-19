import { type ReactNode, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { api, fields, messageOf, type User } from "../account-api.ts";
import { tabsFor } from "../account-tabs.ts";
import { watchViewer } from "../viewer.ts";

interface SavedLink {
  url: string;
  title: string;
  segment: string;
  notes: string;
}
type Link = SavedLink & { id: string };
interface SharedList {
  name: string;
  items: SavedLink[];
}
interface Shelf extends SharedList {
  id: string;
  shared?: boolean;
  items: Link[];
}
interface Index {
  shelves: Pick<Shelf, "id" | "name">[];
  can_send: boolean;
}

function path(channel: string) {
  return `/api/channels/${encodeURIComponent(channel)}/shelves`;
}

function Links<T extends SavedLink & { id?: string }>({
  items,
  actions,
}: {
  items: T[];
  actions?: (item: T) => ReactNode;
}) {
  if (!items.length) return <p>No links yet.</p>;
  return (
    <ul aria-label="Saved links">
      {items.map((item, i) => (
        <li key={item.id ?? `${item.url}-${i}`}>
          {item.segment && <strong>{item.segment} · </strong>}
          {item.title && <span>{item.title} </span>}
          <a href={item.url} target="_blank" rel="noreferrer">
            {item.url}
          </a>
          {item.notes && <p>{item.notes}</p>}
          {actions?.(item)}
        </li>
      ))}
    </ul>
  );
}

export function SharedShelf() {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>();
  const [shelf, setShelf] = useState<SharedList>();
  const [error, show] = useState("");
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState(location.hash.slice(1));
  useEffect(() => watchViewer(setUser), []);
  useEffect(() => {
    function changed() {
      if (location.hash !== "#main") setToken(location.hash.slice(1));
    }
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  useEffect(() => {
    let active = true;
    setShelf(undefined);
    show("");
    void api<SharedList>("POST", "/api/shelves/read", { token }).then(
      (data) => {
        if (active) setShelf(data);
      },
      () => {
        if (active) show("This share link is unavailable.");
      },
    );
    return () => {
      active = false;
    };
  }, [token]);
  async function importCopy(channel: string) {
    setBusy(true);
    try {
      const copy = await api<{ id: string }>("POST", `${path(channel)}/import`, { token });
      void navigate(`/desk?list=${copy.id}#shelves`);
    } catch (error) {
      show(messageOf(error));
      setBusy(false);
    }
  }
  return (
    <>
      <h1>Shared shelf</h1>
      <div className="producer">
        <section className="link-deck">
          {error && <p role="alert">{error}</p>}
          {shelf ? (
            <>
              <h2>{shelf.name}</h2>
              <p>Read only. Changes to your copy won’t affect this shelf.</p>
              <Links items={shelf.items} />
              {user && tabsFor(user.role).includes("channel") ? (
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() => void importCopy(user.name)}
                >
                  Import a copy
                </button>
              ) : (
                <p>Sign in as a channel owner to import a copy.</p>
              )}
            </>
          ) : (
            !error && <p>Loading shelf…</p>
          )}
        </section>
      </div>
    </>
  );
}

export function Shelves({ channel }: { channel: string }) {
  const base = path(channel);
  const [index, setIndex] = useState<Index>();
  const [selected, select] = useState("");
  const [message, show] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void api<Index>("GET", base).then(
      (data) => {
        if (!active) return;
        setIndex(data);
        const id = new URLSearchParams(location.search).get("list");
        select(data.shelves.find((s) => s.id === id)?.id ?? data.shelves[0]?.id ?? "");
        if (location.hash === "#shelves") document.getElementById("shelves")?.scrollIntoView();
      },
      (error) => {
        if (active) show(messageOf(error));
      },
    );
    return () => {
      active = false;
    };
  }, [base]);
  async function create(form: HTMLFormElement) {
    setBusy(true);
    show("");
    try {
      const { name } = fields(form);
      const { id } = await api<{ id: string }>("POST", base, { name });
      if (index) setIndex({ ...index, shelves: [{ id, name }, ...index.shelves] });
      select(id);
      form.reset();
    } catch (error) {
      show(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  function remove() {
    const shelves = index?.shelves.filter((s) => s.id !== selected) ?? [];
    if (index) setIndex({ ...index, shelves });
    select(shelves[0]?.id ?? "");
  }
  return (
    <section id="shelves" className="link-deck" aria-label="Link shelves">
      <h2>Link shelves</h2>
      <p>
        Save links for later. Sending them to the deck approves them and can start AI summaries.
      </p>
      {message && <p role="alert">{message}</p>}
      {index && (
        <fieldset className="goal-fields" disabled={busy}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void create(e.currentTarget);
            }}
          >
            <label>
              New shelf name
              <input name="name" required maxLength={80} />
            </label>
            <button className="btn" type="submit">
              Create shelf
            </button>
          </form>
          {selected && (
            <>
              <label>
                Shelf
                <select value={selected} onChange={(e) => select(e.target.value)}>
                  {index.shelves.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <ShelfEditor
                key={selected}
                url={`${base}/${selected}`}
                canSend={index.can_send}
                remove={remove}
              />
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}

function ShelfEditor({
  url,
  canSend,
  remove,
}: {
  url: string;
  canSend: boolean;
  remove: () => void;
}) {
  const [shelf, setShelf] = useState<Shelf>();
  const [share, setShare] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, show] = useState("");
  useEffect(() => {
    let active = true;
    void api<Shelf>("GET", url).then(
      (data) => {
        if (active) setShelf(data);
      },
      (error) => {
        if (active) show(messageOf(error));
      },
    );
    return () => {
      active = false;
    };
  }, [url]);
  async function change(method: string, suffix: string, body?: unknown, form?: HTMLFormElement) {
    setBusy(true);
    show("");
    try {
      if (method === "GET") {
        setShelf(await api<Shelf>("GET", url));
        setShare("");
        return;
      }
      const reply = await api<{ token?: string }>(method, url + suffix, body);
      if (!suffix) {
        remove();
        return;
      }
      if (suffix === "/share")
        setShare(reply.token ? `${location.origin}/desk?shelf#${reply.token}` : "");
      if (suffix === "/send") show("Sent to the deck.");
      form?.reset();
      setShelf(await api<Shelf>("GET", url));
    } catch (error) {
      show(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  const send = (items: Link[]) =>
    void change("POST", "/send", { ids: items.map((item) => item.id) });
  return (
    <>
      {message && <p role="status">{message}</p>}
      {shelf && (
        <fieldset className="goal-fields" disabled={busy}>
          <h3>{shelf.name}</h3>
          <p>
            {shelf.shared
              ? "Anyone with the link can read and copy this shelf, including future changes and notes."
              : "No share link is active. Sharing includes notes and future changes."}
          </p>
          <div className="deck-actions">
            <button type="button" className="btn" onClick={() => void change("GET", "")}>
              Refresh shelf
            </button>
            <button className="btn" type="button" onClick={() => void change("POST", "/share")}>
              {shelf.shared ? "Replace share link" : "Create share link"}
            </button>
            {shelf.shared && (
              <button className="btn" type="button" onClick={() => void change("DELETE", "/share")}>
                Stop sharing
              </button>
            )}
            <button
              className="btn"
              type="button"
              onClick={() => {
                if (window.confirm(`Delete “${shelf.name}” and its saved links?`))
                  void change("DELETE", "");
              }}
            >
              Delete shelf
            </button>
          </div>
          {share && (
            <label>
              Read-only share link
              <input readOnly value={share} onFocus={(e) => e.target.select()} />
            </label>
          )}
          <Links
            items={shelf.items}
            actions={(item) => (
              <div className="deck-actions">
                {canSend && (
                  <button className="btn" type="button" onClick={() => send([item])}>
                    Send to deck
                  </button>
                )}
                <button
                  className="btn"
                  type="button"
                  onClick={() => void change("DELETE", `/items/${item.id}`)}
                >
                  Remove link
                </button>
              </div>
            )}
          />
          {canSend && shelf.items.length > 1 && (
            <button type="button" className="btn" onClick={() => send(shelf.items)}>
              Send all to deck
            </button>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void change("POST", "/items", fields(e.currentTarget), e.currentTarget);
            }}
          >
            <label>
              Link URL
              <input name="url" type="url" required maxLength={2048} />
            </label>
            <label>
              Segment
              <input name="segment" maxLength={80} />
            </label>
            <label>
              Notes
              <textarea name="notes" maxLength={1000} />
            </label>
            <button className="btn" type="submit">
              Save link
            </button>
          </form>
        </fieldset>
      )}
    </>
  );
}
