import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, messageOf } from "../account-api.ts";
import { denied, useDeckFeed } from "../deck-feed.ts";
import { type Question, Questions } from "./Questions.tsx";
import { RelatedReports } from "./RelatedReports.tsx";
import { Shelves } from "./Shelves.tsx";
import "../styles/deck.css";

interface Item {
  id: string;
  url: string;
  title: string;
  segment: string;
  notes: string;
  trigger_warning: string;
  playing: boolean;
  can_search?: boolean;
  enrichment?: {
    summary?: string;
    credibility?: string;
    topics?: string[];
    dmca_risk?: string;
    content_warning?: boolean;
  };
}

interface Deck {
  ai_pause?: string;
  questions: Question[] | null;
  items: Item[];
  can_curate: boolean;
  can_set_now_playing: boolean;
}

export function DeckPanel({
  channel,
  ownerFeed,
}: {
  channel: string;
  ownerFeed?: { revision: number; connected: boolean };
}) {
  const path = `/api/channels/${encodeURIComponent(channel)}/deck`;
  const [deck, setDeck] = useState<Deck>();
  const [open, setOpen] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, show] = useState("");
  const version = useRef(0);
  const clear = useCallback(() => {
    version.current++;
    setDeck(undefined);
    show("Deck access required.");
  }, []);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const data = await api<Deck>("GET", path);
      if (request === version.current) {
        setDeck(data);
        show("");
      }
    } catch (error) {
      if (request !== version.current) return;
      if (denied(error)) clear();
      else show("Could not load the deck. Try Refresh.");
    }
  }, [path, clear]);

  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      version.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (ownerFeed?.revision) void refresh();
  }, [refresh, ownerFeed?.revision]);

  // Helpers get only deck invalidations. Owners already have the Activity connection.
  const subscribe = !ownerFeed && !!deck;
  const live = useDeckFeed(path, refresh, clear, subscribe);

  async function change(
    id: string,
    action: "play" | "finish" | "post" | "before" | "after",
    target?: string,
  ) {
    if (busy || id === target) return;
    setBusy(true);
    show("");
    try {
      await api("PUT", `${path}/${id}`, { action, target });
      await refresh();
    } catch (error) {
      if (denied(error)) clear();
      else {
        if (error instanceof ApiError && error.status === 409) await refresh();
        show(messageOf(error));
      }
    } finally {
      setBusy(false);
    }
  }

  const playing = deck?.items.find((item) => item.playing);
  const panel = (
    <section className="link-deck" aria-label="Link deck">
      <h2>Link deck · {channel}</h2>
      <div className="deck-actions">
        <button
          type="button"
          className="btn"
          onClick={() => {
            show("");
            void refresh();
          }}
        >
          Refresh deck
        </button>
        <span className="quiet">
          {(ownerFeed?.connected ?? live) ? "Live updates on" : "Live updates offline"}
        </span>
      </div>
      {error && <p role="alert">{error}</p>}
      {deck?.ai_pause && <p>AI summaries paused. {deck.ai_pause}</p>}
      {deck?.questions && (
        <Questions
          channel={channel}
          questions={deck.questions}
          refresh={refresh}
          canShow={deck.can_set_now_playing}
        />
      )}
      {playing && (
        <p role="status">
          <strong>Now playing</strong> · {playing.title || playing.url}
        </p>
      )}
      {deck &&
        (deck.items.length === 0 ? (
          <p>No approved links yet.</p>
        ) : (
          <>
            {deck.can_curate && (
              <p className="quiet">
                Drag a title or use Move up and Move down. Moving across a heading changes the
                segment.
              </p>
            )}
            <ul aria-label="Approved links">
              {deck.items.map((item, index, items) => {
                const expanded = open === item.id;
                const previous = items[index - 1],
                  next = items[index + 1];
                return (
                  <li
                    key={item.id}
                    aria-current={item.playing}
                    onDragOver={(event) => {
                      if (deck.can_curate) event.preventDefault();
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const id = event.dataTransfer.getData("application/x-zaal-deck");
                      const from = items.findIndex((row) => row.id === id);
                      if (deck.can_curate && from >= 0)
                        void change(id, from < index ? "after" : "before", item.id);
                    }}
                  >
                    {previous?.segment !== item.segment && <h3>{item.segment || "Unassigned"}</h3>}
                    <button
                      type="button"
                      className="btn deck-title"
                      aria-expanded={expanded}
                      draggable={deck.can_curate && !busy}
                      onDragStart={(event) =>
                        event.dataTransfer.setData("application/x-zaal-deck", item.id)
                      }
                      onClick={() => setOpen(expanded ? undefined : item.id)}
                    >
                      {expanded ? "▾" : "▸"} {item.title || item.url}
                    </button>
                    {item.trigger_warning && (
                      <p>
                        <strong>Warning</strong> · {item.trigger_warning}
                      </p>
                    )}
                    {expanded && <Details item={item} />}
                    {expanded && item.can_search && (
                      <RelatedReports path={`${path}/${item.id}/related`} />
                    )}
                    <div className="deck-actions">
                      {deck.can_curate && (
                        <>
                          <button
                            type="button"
                            className="btn"
                            disabled={busy || !previous}
                            onClick={() => void change(item.id, "before", previous?.id)}
                          >
                            Move up
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={busy || !next}
                            onClick={() => void change(item.id, "after", next?.id)}
                          >
                            Move down
                          </button>
                        </>
                      )}
                      {deck.can_set_now_playing && item.playing && (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => void change(item.id, "post")}
                        >
                          Post to chat
                        </button>
                      )}
                      {deck.can_set_now_playing && (
                        <button
                          type="button"
                          className="btn fill"
                          disabled={busy}
                          onClick={() => void change(item.id, item.playing ? "finish" : "play")}
                        >
                          {item.playing ? "Finish" : "Set now playing"}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        ))}
    </section>
  );
  return (
    <>
      {panel}
      {deck?.can_curate && <Shelves key={channel} channel={channel} />}
    </>
  );
}

function Details({ item }: { item: Item }) {
  const info = item.enrichment;
  return (
    <>
      <a href={item.url} target="_blank" rel="noreferrer">
        {item.url}
      </a>
      {item.notes && <p>{item.notes}</p>}
      <p>{info?.summary || "No summary"}</p>
      {info?.content_warning && <p>Possible graphic content</p>}
      {info?.credibility && <p>Source rating · {info.credibility}</p>}
      {info?.topics?.length ? <p>{info.topics.join(" · ")}</p> : null}
      {info?.dmca_risk && <p>DMCA risk · {info.dmca_risk} (advice only)</p>}
    </>
  );
}
