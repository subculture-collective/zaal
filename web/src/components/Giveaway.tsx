import { useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";

export interface Giveaway {
  id: string;
  prize: string;
  keyword: string;
  cost: number;
  minutes: number;
  days: number;
  winners: number;
  ends_at: string;
  entered?: boolean;
}

export function entryTerms(g: Giveaway) {
  return [
    g.days && `Follow for ${g.days} ${g.days === 1 ? "day" : "days"}`,
    g.minutes && `Watch for ${g.minutes} min`,
    g.cost ? `${g.cost} points` : "Free entry",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function entryCommand(g: Giveaway) {
  return g.cost ? `${g.keyword} ${g.cost}` : g.keyword;
}

export function ChatGiveaway({ channel, signedIn }: { channel: string; signedIn: boolean }) {
  const path = `/api/giveaways/${encodeURIComponent(channel)}`;
  const [active, setActive] = useState<Giveaway | null>(null);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      let delay = 15000;
      try {
        const g = await api<Giveaway | null>("GET", path);
        if (stopped) return;
        setActive(g);
        if (g) delay = Math.max(500, Math.min(delay, Date.parse(g.ends_at) - Date.now()));
      } catch {
        // A missed room hint or network failure recovers on the next read.
      }
      if (!stopped) timer = setTimeout(refresh, delay);
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path]);
  if (!active) return null;
  return <Entry key={active.id} giveaway={active} path={path} signedIn={signedIn} />;
}

function Entry({
  giveaway: g,
  path,
  signedIn,
}: {
  giveaway: Giveaway;
  path: string;
  signedIn: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [entered, setEntered] = useState(false);
  const [error, setError] = useState("");
  async function enter() {
    if (g.cost && !window.confirm(`Spend ${g.cost} channel points to enter for ${g.prize}?`))
      return;
    setBusy(true);
    try {
      await api("POST", `${path}/${g.id}/entries`);
      setEntered(true);
      setError("");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="chat-poll" open>
      <summary>Giveaway · {g.prize}</summary>
      <small>
        {entryTerms(g)} · Closes at {new Date(g.ends_at).toLocaleTimeString()}
      </small>
      <div>
        {!signedIn ? (
          "Sign in to enter"
        ) : entered || g.entered ? (
          "You entered the giveaway."
        ) : (
          <>
            <span>
              Type <code>{entryCommand(g)}</code> or
            </span>
            <button type="button" className="btn" disabled={busy} onClick={() => void enter()}>
              {g.cost ? `Enter for ${g.cost} points` : "Enter giveaway"}
            </button>
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
