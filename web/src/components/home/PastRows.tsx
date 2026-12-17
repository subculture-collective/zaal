// The recent recordings and the top clips of every channel, as rows of cards. The API does not say
// which streams are mature, so these are not hidden for a viewer who hides mature streams, as on a
// category page.

import type { Clip } from "../../clips.ts";
import type { Recording } from "../../past.ts";
import { useLoaded } from "../Channel.tsx";
import { ClipCard, PastCard } from "../PastCard.tsx";
import { Row } from "./Row.tsx";

const shown = 8;

interface Past extends Recording {
  broadcast: string;
}

export function RecordingsRow() {
  const state = useLoaded<Past>(async (signal) => {
    const response = await fetch("/api/vods", { signal });
    // Without a bucket the server keeps no recordings.
    if (response.status === 503) return [];
    if (!response.ok) throw new Error(`recordings: ${response.status}`);
    return ((await response.json()) as { recordings: Past[] }).recordings.slice(0, shown);
  }, "recordings");
  return (
    <Row
      id="home-recordings"
      title="Recent recordings"
      state={state}
      empty="No recordings yet."
      failed="Cannot load the recordings right now."
    >
      {(recordings) =>
        recordings.map((recording) => (
          <PastCard
            key={`${recording.broadcast}/${recording.id}`}
            broadcast={recording.broadcast}
            item={recording}
          />
        ))
      }
    </Row>
  );
}

export function ClipsRow() {
  const state = useLoaded<Clip>(async (signal) => {
    const query = new URLSearchParams({ sort: "top", window: "30d", limit: String(shown) });
    const response = await fetch(`/api/clips?${query}`, { signal });
    if (!response.ok) throw new Error(`clips: ${response.status}`);
    return ((await response.json()) as { clips: Clip[] }).clips;
  }, "clips");
  return (
    <Row
      id="home-clips"
      title="Top clips"
      state={state}
      empty="No clips in the last 30 days."
      failed="Cannot load the clips right now."
    >
      {(clips) => clips.map((clip) => <ClipCard key={clip.id} clip={clip} />)}
    </Row>
  );
}
