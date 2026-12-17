// Making a clip from the watch page: the Clip control in the player's bar and Alt+X start it,
// and the link to the new clip, or why it failed, shows under the video (ClipStatus).
import { type RefObject, useCallback, useEffect, useState } from "react";
import type { Player } from "../../../player/index.ts";
import { type Clip, clipRequest, createClip, signedIn } from "../../clips.ts";
import type { Recording } from "../../past.ts";
import { sessionChanged } from "../../viewer.ts";

export type ClipResult =
  | { state: "idle" }
  | { state: "clipping" }
  | { state: "done"; clip: Clip }
  | { state: "failed"; reason: string };

export interface ClipState {
  /** Undefined until the page knows; signed out, the bar offers sign-in instead. */
  signedIn: boolean | undefined;
  result: ClipResult;
  /** How long a clip of a recording is, in seconds. */
  length: number;
  setLength: (seconds: number) => void;
  /** Makes the clip; does nothing while signed out or while one is being made. */
  clip: () => void;
}

export function useClip(
  player: Player | null,
  stream: string,
  recording: Recording | undefined,
  videoRef: RefObject<HTMLVideoElement | null>,
): ClipState {
  const [isSignedIn, setSignedIn] = useState<boolean>();
  const [result, setResult] = useState<ClipResult>({ state: "idle" });
  const [length, setLength] = useState(30);
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void signedIn().then((yes) => {
        if (request === revision) setSignedIn(yes);
      });
    };
    refresh();
    window.addEventListener(sessionChanged, refresh);
    return () => {
      revision++;
      window.removeEventListener(sessionChanged, refresh);
    };
  }, []);

  const busy = result.state === "clipping";
  const recordingId = recording?.id;
  const clip = useCallback(() => {
    if (!isSignedIn || busy) return;
    setResult({ state: "clipping" });
    createClip(
      clipRequest({
        broadcast: stream,
        recording: recordingId,
        positionSeconds: videoRef.current?.currentTime ?? 0,
        lengthSeconds: length,
        atMs: player?.wallClock?.getTime(),
      }),
    ).then(
      (made) => setResult({ state: "done", clip: made }),
      (error: Error) => setResult({ state: "failed", reason: error.message }),
    );
  }, [isSignedIn, busy, stream, recordingId, videoRef, length, player]);

  return { signedIn: isSignedIn, result, length, setLength, clip };
}
