import { useEffect, useEffectEvent, useRef, useState } from "react";
import { playRecording } from "../../player/recording.ts";
import type { Clip } from "../clips.ts";
import { resolveTrack, restoreQueue, skip } from "../watch-queue.ts";
import "../styles/clip.css";

export function WatchQueue({
  source,
  ids,
  next,
}: {
  source: string;
  ids: string[];
  next?: string;
}) {
  const [queue, setQueue] = useState(() => restoreQueue(source));
  const [title, setTitle] = useState("");
  const player = useRef<HTMLDivElement>(null);
  const sound = useRef<{ muted: boolean; volume: number } | null>(null);
  const backwards = useRef(false);

  function move(step: -1 | 1) {
    backwards.current = step < 0;
    setQueue((q) => q && { ...q, index: q.index + step });
  }

  useEffect(() => {
    if (!queue) return;
    try {
      sessionStorage.setItem("zaal.queue", JSON.stringify({ source, ...queue }));
    } catch {
      // Playback still works without storage.
    }
  }, [source, queue]);

  const ended = useEffectEvent(() => {
    if (!queue?.autoplay) return false;
    move(1);
    return true;
  });

  const id = queue?.ids[queue.index];
  const cursor = queue?.next;
  useEffect(() => {
    const container = player.current;
    if (!container) return;
    const controller = new AbortController();
    const { signal } = controller;
    let playback: ReturnType<typeof playRecording> | undefined;
    let done = false;
    setTitle("");
    function unavailable() {
      if (signal.aborted || done) return;
      done = true;
      const previous = backwards.current;
      setQueue((q) => q && skip(q, previous));
    }
    async function play(container: HTMLElement) {
      if (!id) {
        if (!cursor) return;
        const response = await fetch(`${source}&cursor=${encodeURIComponent(cursor)}`, { signal });
        if (!response.ok) throw new Error("Feed unavailable");
        const page: { clips: Clip[]; next?: string } = await response.json();
        if (signal.aborted) return;
        setQueue(
          (q) => q && { ...q, ids: [...q.ids, ...page.clips.map((c) => c.id)], next: page.next },
        );
        return;
      }
      const track = await resolveTrack(source, id, signal);
      if (signal.aborted) return;
      if (!track) return unavailable();
      setTitle(track.title);
      const video = document.createElement("video");
      video.controls = true;
      video.addEventListener("error", unavailable, { signal });
      function finish() {
        if (done || signal.aborted) return;
        done = ended();
      }
      video.addEventListener("ended", finish, { signal });
      const { start, end, playlist } = track;
      if (start !== undefined) {
        video.addEventListener(
          "seeking",
          () => {
            if (video.currentTime < start) video.currentTime = start;
          },
          { signal },
        );
      }
      playback = playRecording(container, video, {
        playlist,
        start,
        sound: sound.current,
        onSound: (value) => {
          sound.current = value;
        },
        onError: unavailable,
        onProgress: ({ position }) => {
          if (end === undefined || position < end) return;
          video.pause();
          if (position > end) video.currentTime = end;
          finish();
        },
      });
    }
    play(container).catch(() => {
      if (!signal.aborted) setTitle("Queue unavailable. Close the queue and try again.");
    });
    return () => {
      controller.abort();
      playback?.close();
    };
  }, [source, id, cursor]);

  if (!queue)
    return ids.length ? (
      <button
        type="button"
        className="btn"
        onClick={() => {
          backwards.current = false;
          setQueue({ ids, index: 0, next, autoplay: true });
        }}
      >
        {source.startsWith("/api/playlists/") ? "Play playlist" : "Play feed"}
      </button>
    ) : null;

  return (
    <section aria-label="Watch queue" className="clip">
      <p role="status">{title || (id || cursor ? "Loading…" : "End of queue")}</p>
      <div ref={player} className="clip-player" />
      <div className="clip-share">
        <button type="button" className="btn" disabled={!queue.index} onClick={() => move(-1)}>
          Previous
        </button>
        <button
          type="button"
          className="btn"
          disabled={!id || (!cursor && queue.index + 1 === queue.ids.length)}
          onClick={() => move(1)}
        >
          Next
        </button>
        <label>
          <input
            type="checkbox"
            checked={queue.autoplay}
            onChange={() => setQueue({ ...queue, autoplay: !queue.autoplay })}
          />
          Autoplay
        </label>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setQueue(undefined);
            try {
              sessionStorage.removeItem("zaal.queue");
            } catch {
              /* Storage is optional. */
            }
          }}
        >
          Close queue
        </button>
      </div>
    </section>
  );
}
