import { useState } from "react";
import type { Reactions } from "../clips.ts";

export function ClipReactions({ id, initial }: { id: string; initial: Reactions }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function toggle(kind: "vote" | "favourite", active: boolean) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/clips/${encodeURIComponent(id)}/${kind}`, {
        method: active ? "DELETE" : "PUT",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setState(data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="clip-share">
      <span>
        {state.votes} {state.votes === 1 ? "vote" : "votes"}
      </span>
      {state.signed_in ? (
        <>
          <button
            type="button"
            disabled={busy}
            aria-pressed={state.voted}
            onClick={() => toggle("vote", state.voted)}
          >
            {state.voted ? "Undo vote" : "Vote up"}
          </button>
          <button
            type="button"
            disabled={busy}
            aria-pressed={state.favourite}
            onClick={() => toggle("favourite", state.favourite)}
          >
            {state.favourite ? "Remove favourite" : "Favourite"}
          </button>
          <a href="/clip.html?favourites">My favourites</a>
        </>
      ) : (
        <a href="/account.html">Sign in to vote or favourite</a>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
