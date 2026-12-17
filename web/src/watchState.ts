import { type OfflineState, showsOfflineCard } from "./offline.ts";
import type { Recording } from "./past.ts";

interface WatchInput extends Omit<OfflineState, "recordingOpen"> {
  gated: boolean;
  recordingLoading: boolean;
  recording: Pick<Recording, "live"> | null;
}

export function watchState(input: WatchInput) {
  const { recording, gated, recordingLoading } = input;
  // The header can still say offline while the warning covers the player.
  const card = showsOfflineCard({ ...input, recordingOpen: recording !== null });
  const playback = recordingLoading
    ? "loading"
    : recording
      ? recording.live
        ? "rewind"
        : "recording"
      : "live";
  const mode = gated ? "gated" : card ? "offline" : playback;
  return {
    card,
    mode,
    startLive: mode === "live",
    heartbeat: mode === "live" || mode === "rewind",
  };
}
