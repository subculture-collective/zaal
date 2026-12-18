import { useEffect, useEffectEvent, useState } from "react";
import type { ChatLine } from "../../chat/room.ts";

interface Levels {
  labels: string[];
  thresholds: number[];
  owner: boolean;
  hidden: boolean | null;
  leaderboard: boolean;
  top: { name: string; earned: number; badge: string }[];
}

function path(channel: string) {
  return `/api/channels/${encodeURIComponent(channel)}/levels`;
}

export function ChannelLevels({ channel }: { channel: string }) {
  const [data, setData] = useState<Levels>();
  const [revision, reload] = useState(0);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    fetch(path(channel))
      .then(async (r) => {
        if (!r.ok) throw Error();
        const next = await r.json();
        if (active) setData(next);
      })
      .catch(() => {
        if (active && revision) setError(true);
      });
    return () => {
      active = false;
    };
  }, [channel, revision]);
  if (!data || (!data.leaderboard && data.hidden === null)) return null;
  async function save(suffix: string, body: object) {
    setBusy(true);
    setError(false);
    try {
      const r = await fetch(path(channel) + suffix, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw Error();
      reload((n) => n + 1);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="channel-levels">
      <summary>Channel levels{data.leaderboard ? " and leaderboard" : ""}</summary>
      {data.leaderboard && (
        <>
          <h3>Lifetime points</h3>
          {data.top.length === 0 && <p>No entries yet.</p>}
          <ol>
            {data.top.map((e) => (
              <li key={e.name}>
                {e.name} · {e.badge} · {e.earned.toLocaleString()}
              </li>
            ))}
          </ol>
        </>
      )}
      {data.hidden !== null && (
        <label>
          <input
            type="checkbox"
            checked={data.hidden}
            disabled={busy}
            onChange={(e) => void save("/privacy", { hidden: e.target.checked })}
          />{" "}
          Hide me from this leaderboard
        </label>
      )}
      {data.owner && (
        <form
          key={data.labels.join("|")}
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void save("", { labels: f.getAll("label"), leaderboard: f.has("board") });
          }}
        >
          <p>Rename chat badges by lifetime points earned. Spending points keeps your level.</p>
          {data.labels.map((label, i) => (
            <label key={data.thresholds[i]}>
              {data.thresholds[i]} points{" "}
              <input name="label" required maxLength={20} defaultValue={label} />
            </label>
          ))}
          <label>
            <input type="checkbox" name="board" defaultChecked={data.leaderboard} /> Show
            leaderboard
          </label>
          <button type="submit" className="btn" disabled={busy}>
            Save levels
          </button>
        </form>
      )}
      {error && <p role="alert">Could not save levels. Check the names and try again.</p>}
    </details>
  );
}

// Read one batch for the mounted chat rows. Coalesce bursts and refresh
// existing senders periodically for awards that happen outside chat.
export function useBadges(
  channel: string | undefined,
  revision: number | undefined,
  lines: readonly ChatLine[],
) {
  const [badges, setBadges] = useState<Record<string, string>>({});
  const ids = [...new Set(lines.map((l) => l.userId).filter((id) => id?.length === 36))]
    .slice(0, 200)
    .join(",");
  const [batch, setBatch] = useState("");
  const pending = ids !== batch;
  const flush = useEffectEvent(() => setBatch(ids));
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(flush, 300);
    return () => clearTimeout(timer);
  }, [pending]);
  useEffect(() => {
    if (!channel || !batch) return;
    void revision; // An owner rename invalidates every mounted label.
    let active = true;
    async function refresh() {
      try {
        const r = await fetch(`${path(channel ?? "")}/badges`, {
          method: "POST",
          body: JSON.stringify(batch.split(",")),
        });
        if (r.ok) {
          const next = await r.json();
          if (active) setBadges(next);
        }
      } catch {
        /* Chat stays usable during a control plane outage. */
      }
    }
    void refresh();
    const timer = setInterval(refresh, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [channel, batch, revision]);
  return badges;
}
