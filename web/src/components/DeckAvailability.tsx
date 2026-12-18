import { useCallback, useEffect, useRef, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { denied } from "../deck-feed.ts";
import "../styles/deck.css";

const colors = { green: "🟢 Green", yellow: "🟡 Yellow", red: "🔴 Red" } as const;
type Color = keyof typeof colors;
interface Entry {
  name: string;
  status: Color;
  note: string;
  remaining_ms: number;
}

export function DeckAvailability({ channel }: { channel: string }) {
  const path = `/api/channels/${encodeURIComponent(channel)}/deck/availability`;
  const [entries, setEntries] = useState<(Entry & { expires: number })[]>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, show] = useState("");
  const version = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++version.current;
    const started = Date.now();
    try {
      const rows = await api<Entry[]>("GET", path);
      if (request !== version.current) return;
      setEntries(rows.map((row) => ({ ...row, expires: started + row.remaining_ms })));
      show("");
    } catch (error) {
      if (request !== version.current) return;
      setEntries(undefined);
      if (denied(error)) {
        setNote("");
        show("");
      } else show("Could not load team availability.");
    }
  }, [path]);

  useEffect(() => {
    void refresh();
    const poll = window.setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => {
      version.current++;
      window.clearInterval(poll);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  // Remove expired notes even if the next request is slow or the desk goes offline.
  useEffect(() => {
    if (!entries?.length) return;
    const next = Math.min(...entries.map((row) => row.expires));
    const timer = window.setTimeout(() => {
      setEntries((rows) => rows?.filter((row) => row.expires > Date.now()));
    }, next - Date.now());
    return () => window.clearTimeout(timer);
  }, [entries]);

  async function save(status: Color) {
    setBusy(true);
    try {
      await api("PUT", path, { status, note });
      setNote("");
      await refresh();
    } catch (error) {
      if (denied(error)) {
        version.current++;
        setEntries(undefined);
        setNote("");
        show("");
      } else show(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  if (!entries && !error) return null;
  return (
    <section className="link-deck" aria-label="Team availability">
      <h2>Team availability · {channel}</h2>
      {error && <p role="alert">{error}</p>}
      {entries && (
        <>
          <p className="quiet">
            Only the deck team sees your status and note. Both reset after six hours.
          </p>
          <label>
            Availability note (optional)
            <input
              value={note}
              disabled={busy}
              maxLength={200}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <div className="deck-actions">
            {(Object.keys(colors) as Color[]).map((status) => (
              <button
                key={status}
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void save(status)}
              >
                Set {colors[status]}
              </button>
            ))}
            <button type="button" className="btn" onClick={refresh}>
              Refresh availability
            </button>
          </div>
          {entries.length ? (
            <ul aria-label="Current availability" aria-live="polite">
              {entries.map((row) => (
                <li key={row.name}>
                  <strong>{row.name}</strong> · {colors[row.status]}
                  {row.note && ` · ${row.note}`}
                </li>
              ))}
            </ul>
          ) : (
            <p>No one has set a status yet.</p>
          )}
        </>
      )}
    </section>
  );
}
