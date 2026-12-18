import type { Player } from "../player/index.ts";

// Start each continuous stretch at zero. A hidden tab or a long scheduling
// gap must never turn into backdated playback on the next heartbeat.
export function watchPoints(broadcast: string, player: Pick<Player, "playing">) {
  let since: number | undefined;
  const reset = () => {
    since = undefined;
  };
  const timer = setInterval(() => {
    if (document.visibilityState !== "visible" || !player.playing) return reset();
    const now = performance.now();
    const elapsed = since === undefined ? 0 : Math.floor(now - since);
    if (since !== undefined && elapsed < 30_000) return;
    since = now;
    const ms = elapsed > 60_000 ? 0 : elapsed;
    void fetch(`/api/points/watch/${encodeURIComponent(broadcast)}?played_ms=${ms}`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
    })
      .then((response) => {
        if (response.status === 401) clearInterval(timer);
      })
      .catch(reset);
  }, 1000);
  document.addEventListener("visibilitychange", reset);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", reset);
  };
}
