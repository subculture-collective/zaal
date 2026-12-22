// Making a clip from the watch page: the Clip control in the player's bar and Alt+X start it,
// and the link to the new clip, or why it failed, shows under the video (ClipStatus).
import { type RefObject, useCallback, useEffect, useState } from "react";
import type { Player } from "../../../player/index.ts";
import { type Clip, createClip, MAX_CLIP_MS, mayClip, signedIn } from "../../clips.ts";
import { followsSaved } from "../../follow-store.ts";
import { liveBroadcastRecording, type Recording } from "../../past.ts";
import { sessionChanged } from "../../viewer.ts";

export type ClipResult =
  | { state: "idle" }
  | { state: "clipping" }
  | { state: "done"; clip: Clip }
  | { state: "failed"; reason: string };

export interface ClipState {
  /** Undefined until the page knows; signed out, the bar offers sign-in instead. */
  signedIn: boolean | undefined;
  /** False when the streamer does not let this viewer clip; the player then has no Clip. */
  allowed: boolean;
  result: ClipResult;
  draft?: { source: Recording; offset: number; seconds: number };
  cancel: () => void;
  save: (start: number, end: number, title: string) => void;
  clip: () => void;
}

export function useClip(
  player: Player | null,
  stream: string,
  recording: Recording | undefined,
  videoRef: RefObject<HTMLVideoElement | null>,
): ClipState {
  const [isSignedIn, setSignedIn] = useState<boolean>();
  const [allowed, setAllowed] = useState(true);
  const [result, setResult] = useState<ClipResult>({ state: "idle" });
  const [draft, setDraft] = useState<ClipState["draft"]>();
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      // Both at once, so a refused viewer never sees the button come and go.
      void Promise.all([signedIn(), mayClip(stream)]).then(([yes, may]) => {
        if (request !== revision) return;
        setSignedIn(yes);
        setAllowed(may);
      });
    };
    refresh();
    window.addEventListener(sessionChanged, refresh);
    window.addEventListener(followsSaved, refresh);
    return () => {
      revision++;
      window.removeEventListener(sessionChanged, refresh);
      window.removeEventListener(followsSaved, refresh);
    };
  }, [stream]);

  const busy = result.state === "clipping";
  const clip = useCallback(async () => {
    if (!isSignedIn || busy || draft) return;
    const position = Math.round((videoRef.current?.currentTime ?? 0) * 1000);
    const clock = player?.wallClock?.getTime();
    setResult({ state: "clipping" });
    try {
      const source = recording ?? (await liveBroadcastRecording(stream));
      if (!source) throw new Error("No live recording available yet.");
      // The recorder index can lag the player. The live API waits for the captured frame.
      const limit =
        !recording && clock && source.started_at
          ? clock - Date.parse(source.started_at)
          : source.duration_ms;
      const seconds = Math.floor(Math.min(MAX_CLIP_MS, limit - (recording ? position : 0)) / 1000);
      const offset = recording ? position : limit - seconds * 1000;
      if (seconds < 1) throw new Error("Choose a moment with at least one second of video.");
      setDraft({ source, offset, seconds });
      setResult({ state: "idle" });
    } catch (error) {
      setResult({ state: "failed", reason: (error as Error).message });
    }
  }, [isSignedIn, busy, draft, recording, stream, videoRef, player]);

  function save(start: number, end: number, title: string) {
    if (!draft || busy || !isSignedIn || !title.trim()) return;
    const { source, offset } = draft;
    const at = source.started_at ? Date.parse(source.started_at) + offset + end * 1000 : undefined;
    // controld clamps older live endpoints to the last minute. Never silently move the cut.
    if (source.live && at !== undefined && at < Date.now() - MAX_CLIP_MS) {
      setResult({
        state: "failed",
        reason: "That moment has left the live window. Choose a later end or reopen Clip.",
      });
      return;
    }
    setResult({ state: "clipping" });
    createClip({
      broadcast: stream,
      ...(source.live ? { at_ms: at } : { recording: source.id, start_ms: offset + start * 1000 }),
      duration_ms: (end - start) * 1000,
      title: title.trim(),
    }).then(
      (clip) => {
        setDraft(undefined);
        setResult({ state: "done", clip });
      },
      (error: Error) => setResult({ state: "failed", reason: error.message }),
    );
  }
  return {
    signedIn: isSignedIn,
    allowed,
    result,
    draft,
    clip,
    save,
    cancel: () => {
      setDraft(undefined);
      setResult({ state: "idle" });
    },
  };
}
