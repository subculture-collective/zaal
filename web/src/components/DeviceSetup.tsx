// The check before joining Stage: the camera's picture, a choice of camera and microphone, a level
// meter, and two buttons to join with the microphone muted or the camera off. It asks the browser
// for the devices, says what to do when it cannot have them, and joins only when at least one works.
// Going live from the browser shows the same preview (GoLiveDialog.tsx).

import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { deviceChoices, rememberedDevice, selectedDevice, setupState } from "../stage-devices.ts";
import { DeviceSelect } from "./DeviceControls.tsx";
import { MuteButton } from "./MuteButton.tsx";
import { type DevicePreview, useDevicePreview } from "./useDevicePreview.ts";
import type { StageMedia } from "./useStageRoom.ts";
import "../styles/setup.css";

export function DeviceSetup({
  children,
  joinLabel,
  onJoin,
  onCancel,
}: {
  /** What the page asks before Join, such as a guest's name. */
  children?: ReactNode;
  joinLabel: string;
  /** Joins with the checked tracks; `take` gives them over. */
  onJoin: (take: () => StageMedia) => void;
  onCancel?: () => void;
}) {
  const preview = useDevicePreview();
  const state = setupState(preview.access);
  const waiting = state.reason || (preview.opening ? "Starting your device…" : "");
  const [joining, setJoining] = useState(false);
  const reason = useId();

  return (
    <form
      className="setup"
      aria-label="Check your camera and microphone"
      onSubmit={(event) => {
        event.preventDefault();
        if (!state.canJoin || preview.opening || joining) return;
        setJoining(true);
        onJoin(preview.handOver);
      }}
      onPointerDown={preview.wake}
      onKeyDown={preview.wake}
    >
      {children}
      <DeviceCheck preview={preview} />
      <p id={reason} className="setup-reason quiet" aria-live="polite">
        {waiting}
      </p>
      <div className="row">
        {state.retry && (
          <button type="button" className="btn" onClick={preview.start}>
            Try again
          </button>
        )}
        <button
          type="submit"
          className="btn fill"
          disabled={!state.canJoin || preview.opening || joining}
          aria-describedby={waiting ? reason : undefined}
        >
          {joinLabel}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/** The picture, the level meter, and the choice and mute of each device. */
export function DeviceCheck({
  preview,
  cameraRequired = false,
}: {
  preview: DevicePreview;
  /** Leaves out the button that turns the camera off. */
  cameraRequired?: boolean;
}) {
  const picture = useRef<HTMLVideoElement>(null);
  const cameraTrack = preview.tracks.camera;

  useEffect(() => {
    const element = picture.current;
    if (!element || !cameraTrack) return;
    cameraTrack.attach(element);
    return () => {
      cameraTrack.detach(element);
    };
  }, [cameraTrack]);

  const cameras = deviceChoices(preview.list, "camera");
  const microphones = deviceChoices(preview.list, "microphone");
  const hasCamera = preview.access.camera === "ready" && cameraTrack !== undefined;
  const hasMicrophone = preview.access.microphone === "ready";
  const showsPicture = hasCamera && preview.on.camera;

  return (
    <>
      <div className="preview">
        {/* Your own picture; its sound is never played back. */}
        <video ref={picture} autoPlay playsInline muted hidden={!showsPicture} />
        {!showsPicture && (
          <p className="quiet away">
            {hasCamera
              ? "Camera off"
              : preview.access.camera === "asking"
                ? "Starting…"
                : "No camera"}
          </p>
        )}
      </div>
      {hasMicrophone && (
        <meter
          className="meter"
          aria-label="Microphone level"
          min={0}
          max={100}
          value={Math.round(preview.level * 100)}
          data-level={preview.level}
        />
      )}
      <div className="row">
        {hasCamera && (
          <>
            <DeviceSelect
              kind="camera"
              choices={cameras}
              value={selectedDevice(cameras, preview.current.camera, rememberedDevice("camera"))}
              onChange={(id) => void preview.choose("camera", id)}
            />
            {!cameraRequired && (
              <MuteButton
                kind="camera"
                off={!preview.on.camera}
                onToggle={() => void preview.toggle("camera")}
              />
            )}
          </>
        )}
        {hasMicrophone && (
          <>
            <DeviceSelect
              kind="microphone"
              choices={microphones}
              value={selectedDevice(
                microphones,
                preview.current.microphone,
                rememberedDevice("microphone"),
              )}
              onChange={(id) => void preview.choose("microphone", id)}
            />
            <MuteButton
              kind="microphone"
              off={!preview.on.microphone}
              onToggle={() => void preview.toggle("microphone")}
            />
          </>
        )}
      </div>
    </>
  );
}
