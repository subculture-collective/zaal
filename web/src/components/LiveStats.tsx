// The strip across the top of the producer desk: how the stream under way is going. It shows the
// streamer's own channel only, and counts, never who.

import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../account-api.ts";
import { goLive } from "../golive/state.ts";
import {
  bitrate,
  duration,
  hiddenTiles,
  type LiveStats as Stats,
  type StatTile,
  saveHiddenTiles,
  statTiles,
} from "../live-stats.ts";
import "../styles/live-stats.css";

const refreshMs = 5_000;

export function LiveStats({ channel }: { channel: string }) {
  // undefined while loading, null when the last request failed.
  const [reply, setReply] = useState<{ stats: Stats; at: number } | null>();
  const [now, setNow] = useState(() => Date.now());
  const [hidden, setHidden] = useState(() => hiddenTiles(channel));
  const browser = useSyncExternalStore(goLive.subscribe, goLive.get);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // One request at a time, so a slow server is not asked again before it answers.
    async function load() {
      try {
        const stats = await api<Stats>("GET", "/api/channel/stats");
        if (stopped) return;
        setReply({ stats, at: Date.now() });
        setNow(Date.now());
      } catch {
        if (!stopped) setReply(null);
      }
      if (!stopped) timer = setTimeout(load, refreshMs);
    }
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  // The session time counts on between replies.
  const live = reply?.stats.live === true;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [live]);

  function read(tile: StatTile): { value: string; note?: string; state?: string } {
    if (!reply) return { value: "—" };
    const { stats, at } = reply;
    if (!stats.live) return { value: "Offline" };
    switch (tile) {
      case "time":
        return { value: duration(stats.seconds + (now - at) / 1000) };
      case "viewers":
        return { value: String(stats.viewers) };
      case "follows":
        return { value: String(stats.follows) };
      case "bitrate":
        // A stream from this browser goes past the ingest gateway, which measures the others.
        if (browser.phase !== "idle")
          return {
            value: bitrate({ state: "healthy", kbps: browser.kbps }).value,
            note: "From this browser",
          };
        return { ...bitrate(stats.ingest), state: stats.ingest.state };
    }
  }

  function show(tile: StatTile, shown: boolean) {
    const next = shown ? hidden.filter((id) => id !== tile) : [...hidden, tile];
    setHidden(next);
    saveHiddenTiles(channel, next);
  }

  return (
    <section className="live-stats" aria-label="Live stats">
      <dl>
        {statTiles
          .filter((tile) => !hidden.includes(tile.id))
          .map(({ id, label }) => {
            const { value, note, state } = read(id);
            return (
              <div key={id} data-state={state}>
                <dt>{label}</dt>
                <dd>{value}</dd>
                {note && <dd className="live-stats-note">{note}</dd>}
              </div>
            );
          })}
      </dl>
      {reply === null && <p role="status">Live stats are unavailable. Trying again.</p>}
      <details>
        <summary>Choose stats</summary>
        <fieldset>
          <legend>Shown on your desk in this browser</legend>
          {statTiles.map(({ id, label }) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={!hidden.includes(id)}
                onChange={(event) => show(id, event.target.checked)}
              />
              {label}
            </label>
          ))}
        </fieldset>
      </details>
    </section>
  );
}
