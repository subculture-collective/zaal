import { type Clip, clipTitle } from "./clips.ts";
import { pastBroadcasts } from "./past.ts";

export type PlaylistItem = {
  id: number;
  title?: string;
  clip_id?: string;
  broadcast: string;
  recording?: string;
  start_ms: number;
  end_ms: number;
};

export type Queue = {
  ids: string[];
  index: number;
  next?: string;
  autoplay: boolean;
};

export function restoreQueue(source: string): Queue | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem("zaal.queue") ?? "null");
    if (
      saved?.source === source &&
      Array.isArray(saved.ids) &&
      saved.ids.every((id: unknown) => typeof id === "string" && /^[\w-]+$/.test(id)) &&
      Number.isInteger(saved.index) &&
      saved.index >= 0 &&
      saved.index <= saved.ids.length &&
      typeof saved.autoplay === "boolean" &&
      (saved.next === undefined || typeof saved.next === "string")
    ) {
      return { ids: saved.ids, index: saved.index, next: saved.next, autoplay: saved.autoplay };
    }
  } catch {
    // Storage may be blocked or contain an older format.
  }
}

/** Remove a failed entry and keep looking in the direction the viewer chose. */
export function skip(queue: Queue, backwards: boolean): Queue {
  const ids = queue.ids.toSpliced(queue.index, 1);
  const index = backwards ? Math.max(0, queue.index - 1) : queue.index;
  return { ...queue, ids, index };
}

export type Track = { title: string; playlist: string; start?: number; end?: number };

// Only identifiers survive a reload. Resolve access and media afresh before each play.
export async function resolveTrack(
  source: string,
  id: string,
  signal: AbortSignal,
): Promise<Track | undefined> {
  let clipID = id;
  if (source.startsWith("/api/playlists/")) {
    const response = await fetch(source, { signal, cache: "no-store" });
    if (!response.ok) throw new Error("Playlist unavailable");
    const { items }: { items?: PlaylistItem[] } = await response.json();
    const item = items?.find((row) => String(row.id) === id);
    if (!item) return;
    if (!item.clip_id) {
      const recordings = await pastBroadcasts(item.broadcast);
      const recording = recordings?.find((r) => r.id === item.recording);
      if (!recording || recording.duration_ms < item.end_ms) return;
      return {
        title: `${item.broadcast} · ${item.start_ms / 1000}–${item.end_ms / 1000}s`,
        playlist: recording.playlist,
        start: item.start_ms / 1000,
        end: item.end_ms / 1000,
      };
    }
    clipID = item.clip_id;
  }
  const response = await fetch(`/api/clips/${encodeURIComponent(clipID)}`, {
    signal,
    cache: "no-store",
  });
  if (!response.ok) return;
  const clip: Clip = await response.json();
  return { title: clipTitle(clip), playlist: clip.playlist };
}
