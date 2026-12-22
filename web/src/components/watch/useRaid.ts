import { useEffect } from "react";
import { broadcastOf, watchPage } from "../../channel.ts";
import { markEntry } from "../../entry.ts";

// Chat may be collapsed. Watch only for new handoffs, so following a link back
// to a channel after a raid never sends the viewer around a loop.
export function useRaid(broadcast: string, watching: boolean) {
  useEffect(() => {
    const stream = broadcast.split("/")[0];
    if (!watching || !/^\w+\.hang$/.test(stream)) return;
    const controller = new AbortController();
    let initial: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const response = await fetch(`/api/raids/${stream}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
        });
        if (response.ok) {
          const raid = await response.json();
          initial ??= raid?.at ?? "";
          if (!controller.signal.aborted && raid && raid.at !== initial) {
            markEntry("raid", broadcastOf(raid.target));
            location.assign(watchPage(broadcastOf(raid.target)));
          }
        }
      } catch {
        /* Retry without interrupting playback. */
      }
      if (!controller.signal.aborted) timer = setTimeout(check, 2000);
    }
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [broadcast, watching]);
}
