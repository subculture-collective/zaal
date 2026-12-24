// Going live from the browser, on the producer desk: the button that opens the dialog, and while
// the stream runs, what viewers get and the controls: microphone, camera, screen, scene, chat and
// alerts, and Stop. It stands above the open section, so they are there in every one of them.

import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { messageOf } from "../account-api.ts";
import { type Quality, qualityName } from "../golive/quality.ts";
import { scene } from "../golive/scene.ts";
import { goLive, type Live, type OverlayKind } from "../golive/state.ts";
import { scenes } from "../presentation-state.ts";
import { MuteButton } from "./MuteButton.tsx";
import { SceneButtons } from "./SceneButtons.tsx";
import { useAskBeforeLeaving } from "./useAskBeforeLeaving.ts";
import "../styles/golive.css";

// The encoders and the relay client come with the dialog: most visits to the desk need neither.
const GoLiveDialog = lazy(() => import("./GoLiveDialog.tsx"));

export function GoLive({ channel }: { channel: string }) {
  const state = useSyncExternalStore(goLive.subscribe, goLive.get);
  const [open, setOpen] = useState(false);
  const live = state.phase !== "idle";
  useAskBeforeLeaving(
    live && "You are live from this browser. Leave this page and end your stream?",
  );
  // The page is left all the same: the camera must not stay on without its controls.
  useEffect(() => () => goLive.controls?.stop(), []);

  return (
    <section className="go-live" aria-label="Stream from this browser">
      {live ? (
        <Running channel={channel} live={state} />
      ) : (
        <div className="go-live-start">
          <button className="btn fill" type="button" onClick={() => setOpen(true)}>
            Go live from this browser
          </button>
          <p className="hint">With your camera and microphone, without streaming software.</p>
        </div>
      )}
      {state.phase === "idle" && state.ended && <p role="alert">{state.ended}</p>}
      {open && (
        <Suspense fallback={<p role="status">Opening your camera…</p>}>
          <GoLiveDialog channel={channel} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </section>
  );
}

const overlays: Record<OverlayKind, string> = { chat: "Chat", alerts: "Alerts" };

function Running({ channel, live }: { channel: string; live: Live }) {
  const picture = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState("");
  const { screen } = useSyncExternalStore(scene.subscribe, scene.get);
  useEffect(() => {
    if (picture.current) goLive.controls?.preview(picture.current);
    return () => goLive.controls?.preview();
  }, []);

  async function attempt(work: Promise<void> | undefined) {
    setError("");
    try {
      await work;
    } catch (failure) {
      setError(messageOf(failure));
    }
  }

  return (
    <>
      <canvas
        ref={picture}
        width={640}
        height={360}
        role="img"
        aria-label="What your viewers see"
      />
      <div className="go-live-running">
        <p>
          <strong>{live.phase === "live" ? "Live from this browser" : "Connecting again…"}</strong>{" "}
          <span className="hint">
            {qualityName(live.quality)} · {(live.kbps / 1000).toFixed(1)} Mbit/s
          </span>
        </p>
        <div className="actions">
          {live.on.microphone !== undefined && (
            <MuteButton
              kind="microphone"
              off={!live.on.microphone}
              onToggle={() => goLive.controls?.toggle("microphone")}
            />
          )}
          <MuteButton
            kind="camera"
            off={!live.on.camera}
            onToggle={() => goLive.controls?.toggle("camera")}
          />
          {/* A phone's browser shares no screen. */}
          {"getDisplayMedia" in navigator.mediaDevices && (
            <button
              className="btn"
              type="button"
              onClick={() =>
                live.screen ? goLive.controls?.unshare() : void attempt(goLive.controls?.share())
              }
            >
              {live.screen ? "Stop sharing your screen" : "Share your screen"}
            </button>
          )}
          <button className="btn fill" type="button" onClick={() => goLive.controls?.stop()}>
            Stop streaming
          </button>
        </div>
        {live.screen?.sound && (
          <label className="go-live-volume">
            Volume of your screen
            <input
              type="range"
              min={0}
              max={100}
              value={live.volume}
              onChange={(event) => goLive.controls?.volume(Number(event.target.value))}
            />
          </label>
        )}
        {live.screen && !live.screen.sound && (
          <p className="hint">
            Viewers do not hear what you share. To send its sound, share again and turn the sound on
            where you pick what to share. If there is no such choice, share a tab from Chrome or
            Edge.
          </p>
        )}
        <div className="go-live-picture">
          <SceneButtons
            channel={channel}
            hint={
              screen && live.on.microphone && !live.lost.includes("microphone")
                ? `Viewers see “${scenes[screen]}” and still hear your microphone.`
                : undefined
            }
          />
          <fieldset className="go-live-overlays">
            <legend>On your picture</legend>
            {(Object.keys(overlays) as OverlayKind[]).map((kind) => (
              <label key={kind}>
                <input
                  type="checkbox"
                  checked={live.overlays[kind]}
                  onChange={() => goLive.controls?.overlay(kind)}
                />
                {overlays[kind]}
              </label>
            ))}
          </fieldset>
        </div>
        <div role="status">
          {notes(live).map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
        {live.lost.map((kind) => (
          <div className="go-live-lost" key={kind} role="alert">
            <p>
              Your {kind} stopped.{" "}
              {kind === "camera" ? "Viewers cannot see you." : "Viewers cannot hear you."} Plug it
              in again or close the app that took it, then press Try again.
            </p>
            <button
              className="btn"
              type="button"
              onClick={() => void attempt(goLive.controls?.reopen(kind))}
            >
              Try again
            </button>
          </div>
        ))}
        {error && <p role="alert">{error}</p>}
      </div>
    </>
  );
}

/** What the streamer should know about the stream now, most pressing first. */
function notes(live: Live): string[] {
  if (live.phase === "reconnecting")
    return ["Your connection dropped. Your stream goes on by itself once it is back."];
  const all: string[] = [];
  if (live.unwatched)
    all.push(
      "The server does not take your stream now. Another stream may be live on your channel, from streaming software or another browser. Stop that one, or stop this one.",
    );
  if (live.stuck)
    all.push(
      "Your connection is too slow even for the lowest quality, so viewers see your stream stop and start. Stop other uploads, move closer to your Wi-Fi or use a cable.",
    );
  else if (live.reason) all.push(lowered(live.pick, live.quality, live.reason));
  return all;
}

function lowered(pick: Quality, now: Quality, reason: NonNullable<Live["reason"]>): string {
  const instead =
    now.height < pick.height ? `viewers get ${now.height}p` : "viewers get less detail";
  switch (reason) {
    case "connection":
      return `Your connection is too slow for the quality you picked, so ${instead}. It goes up again by itself when your connection allows it.`;
    case "computer":
      return `This computer is too busy for the quality you picked, so ${instead}. Close other apps, or pick a lower quality next time.`;
    case "picture":
      return `Your picture has so much movement or detail that it goes over the bitrate you picked, so ${instead}. More light on you often helps.`;
  }
}
