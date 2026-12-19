import { useEffect, useState } from "react";
import { formatDuration, pastBroadcasts, type Recording } from "../../past.ts";
import { type Position, positions, savePosition } from "../../progress.ts";
import { PastCard } from "../PastCard.tsx";
import { Row } from "./Row.tsx";

type Entry = Position & { item: Recording };

export function ContinueWatching({ viewer }: { viewer: string }) {
  const [items, setItems] = useState<Entry[]>([]);
  useEffect(() => {
    let current = true;
    const entries = positions(viewer);
    const catalog = new Map(
      [...new Set(entries.map((row) => row.broadcast))].map((channel) => [
        channel,
        pastBroadcasts(channel).catch(() => undefined),
      ]),
    );
    void Promise.all(
      entries.map(async (row) => {
        const item = (await catalog.get(row.broadcast))?.find((video) => video.id === row.id);
        return item && !item.live && row.seconds * 1000 < item.duration_ms
          ? { ...row, item }
          : undefined;
      }),
    ).then((rows) => {
      if (current) setItems(rows.filter((row) => row !== undefined));
    });
    return () => {
      current = false;
    };
  }, [viewer]);
  if (!items.length) return null;
  return (
    <Row
      id="home-resume"
      title="Continue watching"
      state={{ kind: "ready", items }}
      more={
        <button
          className="btn"
          type="button"
          onClick={() => {
            savePosition(viewer);
            setItems([]);
          }}
        >
          Clear on this device
        </button>
      }
    >
      {(rows) =>
        rows.map(({ broadcast, id, seconds, item }) => (
          <PastCard key={`${broadcast}/${id}`} broadcast={broadcast} item={item} start={seconds}>
            <progress value={seconds * 1000} max={item.duration_ms} aria-label="Watched" />
            <span>Resume at {formatDuration(seconds * 1000)}</span>
          </PastCard>
        ))
      }
    </Row>
  );
}
