import { useCallback, useEffect, useState } from "react";
import { sessionChanged } from "../viewer.ts";

interface Suggestion {
  id: string;
  body: string;
  status: string;
  note: string;
  votes: number;
  voted: boolean;
}
interface Board {
  items: Suggestion[];
  signedIn: boolean;
  owner: boolean;
  moderator: boolean;
}

export function Suggestions({ name }: { name: string }) {
  const base = `/api/channels/${encodeURIComponent(name)}/suggestions`;
  const [board, setBoard] = useState<Board>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await fetch(base);
      if (res.status === 404) return;
      if (!res.ok) throw new Error();
      setBoard(await res.json());
    } catch {
      setError("Could not load suggestions.");
    }
  }, [base]);
  useEffect(() => {
    void load();
    window.addEventListener(sessionChanged, load);
    return () => window.removeEventListener(sessionChanged, load);
  }, [load]);
  async function change(method: string, path: string, form?: HTMLFormElement) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(base + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: form ? JSON.stringify(Object.fromEntries(new FormData(form))) : undefined,
      });
      if (res.status === 429) {
        setError("Please wait a minute before posting again.");
        return;
      }
      if (!res.ok) throw new Error();
      if (method === "POST") form?.reset();
      await load();
    } catch {
      setError("Could not save this change. Refresh and try again.");
    } finally {
      setBusy(false);
    }
  }
  if (!board && !error) return null;
  return (
    <section className="channel-row" aria-label="Suggestions">
      <h2>Suggestions</h2>
      {error && <p role="alert">{error}</p>}
      {board?.signedIn ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void change("POST", "", e.currentTarget);
          }}
        >
          <label>
            Suggest something <input name="body" required maxLength={500} />
          </label>{" "}
          <button className="btn" type="submit" disabled={busy}>
            Post suggestion
          </button>
        </form>
      ) : (
        <p>Sign in to suggest or vote.</p>
      )}
      {board?.items.map((s) => (
        <article key={s.id} style={{ overflowWrap: "anywhere" }}>
          <p>{s.body}</p>
          <p>
            <strong>{s.status}</strong> {s.note}
          </p>
          <p>
            {s.votes} {s.votes === 1 ? "vote" : "votes"}{" "}
            {board.signedIn && (
              <button
                className="btn"
                type="button"
                disabled={busy || s.voted}
                onClick={() => change("PUT", `/${s.id}/vote`)}
              >
                {s.voted ? "Voted" : "Vote"}
              </button>
            )}{" "}
            {board.moderator && (
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => change("DELETE", `/${s.id}`)}
              >
                Remove suggestion
              </button>
            )}
          </p>
          {board.owner && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void change("PATCH", `/${s.id}`, e.currentTarget);
              }}
            >
              <label>
                Status{" "}
                <select name="status" defaultValue={s.status === "open" ? "planned" : s.status}>
                  <option value="planned">Planned</option>
                  <option value="done">Done</option>
                  <option value="declined">Declined</option>
                </select>
              </label>{" "}
              <label>
                Public note <input name="note" required maxLength={500} defaultValue={s.note} />
              </label>{" "}
              <button className="btn" type="submit" disabled={busy}>
                Save decision
              </button>
            </form>
          )}
        </article>
      ))}
    </section>
  );
}
