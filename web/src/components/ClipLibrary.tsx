import { useEffect, useState } from "react";
import type { Clip } from "../clips.ts";
import { ClipCard } from "./PastCard.tsx";
import { Shell } from "./Shell.tsx";

const size = 20;
export function ClipLibrary() {
  const [clips, setClips] = useState<Clip[]>([]);
  const [message, setMessage] = useState("Loading…");
  const [offset, setOffset] = useState(0);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(`/api/clips?favourites=1&limit=${size + 1}&offset=${offset}`, {
        signal: controller.signal,
      });
      if (response.status === 401) {
        setMessage("Sign in to see your favourites.");
        return;
      }
      if (!response.ok) throw new Error();
      const { clips }: { clips: Clip[] } = await response.json();
      setClips((previous) => [...previous, ...clips.slice(0, size)]);
      setMessage(offset === 0 && !clips.length ? "No favourites yet." : "");
      setMore(clips.length > size);
    }
    load().catch(() => {
      if (!controller.signal.aborted) setMessage("Could not load clips.");
    });
    return () => controller.abort();
  }, [offset]);
  return (
    <Shell>
      <h1>My favourites</h1>
      {message && <p role="status">{message}</p>}
      <ul className="cards">
        {clips.map((clip) => (
          <ClipCard key={clip.id} clip={clip} />
        ))}
      </ul>
      {more && (
        <button
          type="button"
          onClick={() => {
            setMore(false);
            setOffset(offset + size);
          }}
        >
          Show more
        </button>
      )}
    </Shell>
  );
}
