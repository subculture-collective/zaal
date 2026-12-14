// What the offline card (#409) reads: how many directory answers in a row left the channel out,
// and the channel's last broadcast.
import { useEffect, useState } from "react";
import { countMisses, isListed, lastBroadcast } from "../../offline.ts";
import { pastBroadcasts, type Recording } from "../../past.ts";

const refreshMs = 10_000;

/**
 * How many answers in a row left the broadcast out of the directory, counted as each answer
 * comes in (0 until the first, and again as soon as it is listed).
 */
export function useMisses(
  channels: readonly { broadcast: string }[] | undefined,
  broadcast: string,
  stream: string,
): number {
  const [misses, setMisses] = useState(0);
  useEffect(() => {
    if (!channels) return;
    const listed = isListed(channels, broadcast, stream);
    setMisses((before) => countMisses(before, listed));
  }, [channels, broadcast, stream]);
  return misses;
}

/**
 * The newest finished recording of the stream, asked again every 10 s while `enabled` so that a
 * broadcast that just ended appears once it is listed. Undefined while loading and when there is none.
 */
export function useLastBroadcast(stream: string, enabled: boolean): Recording | undefined {
  const [last, setLast] = useState<Recording | undefined>();
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const load = () => {
      pastBroadcasts(stream)
        .then((found) => {
          if (current) setLast(lastBroadcast(found));
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, refreshMs);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [stream, enabled]);
  return last;
}
