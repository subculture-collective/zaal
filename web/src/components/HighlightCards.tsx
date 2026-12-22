// The highlights filter of a channel's videos tab (#784). A card is a past broadcast's, with
// the highlight's own title and length, and no view count: views are counted per recording.

import { useEffect, useState } from "react";
import { channelHighlights, type Highlight, highlightPage } from "../highlights.ts";
import { formatDuration } from "../past.ts";
import { relativeAge } from "../watch-info.ts";
import { ReportMenu } from "./watch/ReportMenu.tsx";
import "../styles/directory.css";

export function HighlightCards({ broadcast }: { broadcast: string }) {
  // Undefined while loading, null when it cannot be loaded.
  const [highlights, setHighlights] = useState<Highlight[] | null>();
  useEffect(() => {
    let current = true;
    setHighlights(undefined);
    channelHighlights(broadcast).then(
      (found) => current && setHighlights(found ?? []),
      () => current && setHighlights(null),
    );
    return () => {
      current = false;
    };
  }, [broadcast]);
  if (highlights === undefined) return <p className="quiet">Loading…</p>;
  if (highlights === null) return <p className="quiet">Cannot load this list right now.</p>;
  if (highlights.length === 0) return <p className="quiet">No highlights yet.</p>;
  return (
    <ul className="channel-list cards">
      {highlights.map((highlight) => (
        <li key={highlight.id} className="card past-card channel-video">
          <a className="past-link" href={highlightPage(highlight)}>
            <span className="past-poster">
              {highlight.poster && (
                <img
                  src={highlight.poster}
                  alt=""
                  loading="lazy"
                  onError={(event) => {
                    event.currentTarget.hidden = true;
                  }}
                />
              )}
              <span className="mono past-duration">
                {formatDuration(highlight.end_ms - highlight.start_ms)}
              </span>
            </span>
            <span className="card-title">{highlight.title}</span>
          </a>
          <div className="card-body">
            <p className="quiet">Saved {relativeAge(highlight.created_at, Date.now())}</p>
            <ReportMenu
              target={{ type: "broadcast", id: `${broadcast}/${highlight.recording}` }}
              subject={`the highlight ${highlight.title}`}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
