// "Before you go live": the camera's picture, the choice of camera and microphone, the stream's
// title and category, and the quality. Go live publishes from here straight to the relay
// (golive/publisher.ts), and the desk's strip (GoLive.tsx) takes over.

import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { messageOf } from "../account-api.ts";
import { isLiveAlready, publish } from "../golive/publisher.ts";
import {
  bitrates,
  HEIGHTS,
  type Quality,
  qualityHint,
  RATES,
  rememberChoices,
  rememberedChoices,
  usualBitrate,
  widthOf,
} from "../golive/quality.ts";
import { scene } from "../golive/scene.ts";
import { goLive } from "../golive/state.ts";
import { goesOnHidden, unsupported } from "../golive/support.ts";
import { goLiveState } from "../stage-devices.ts";
import { DeviceCheck } from "./DeviceSetup.tsx";
import { CategoryField, TitleField, useStreamDetails } from "./Metadata.tsx";
import { SceneButtons } from "./SceneButtons.tsx";
import { FormError } from "./useAttempt.tsx";
import { useDevicePreview } from "./useDevicePreview.ts";

export default function GoLiveDialog({
  channel,
  onClose,
}: {
  channel: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  // While the stream starts, closing would leave nobody to stop it.
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (element && !element.open) element.showModal();
    void unsupported().then(setRefusal);
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  const close = () => dialog.current?.close();

  return (
    <dialog
      ref={dialog}
      className="go-live-dialog panel"
      aria-labelledby={heading}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <h2 id={heading}>Before you go live</h2>
      {refusal === undefined ? (
        <p role="status">Checking your browser…</p>
      ) : refusal ? (
        <>
          <p role="alert">{refusal}</p>
          <p>
            Or stream with OBS: your{" "}
            <Link to="/desk#channel" onClick={close}>
              stream key and server address
            </Link>{" "}
            are in your channel settings.
          </p>
          <div className="actions">
            <button className="btn" type="button" onClick={close}>
              Close
            </button>
          </div>
        </>
      ) : (
        <Setup channel={channel} busy={busy} setBusy={setBusy} close={close} />
      )}
    </dialog>
  );
}

function Setup({
  channel,
  busy,
  setBusy,
  close,
}: {
  channel: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  close: () => void;
}) {
  const [{ quality, sound }, setChoices] = useState(rememberedChoices);
  const { height, fps } = quality;
  const preview = useDevicePreview({
    camera: { resolution: { width: widthOf(height), height, frameRate: fps } },
    // Voice isolation is a stronger noise suppression, so the one switch sets both.
    microphone: { ...sound, voiceIsolation: sound.noiseSuppression },
  });
  const state = goLiveState(preview.access);
  const waiting = state.reason || (preview.opening ? "Starting your device…" : "");
  const details = useStreamDetails(channel);
  // Only what was typed here is saved: the desk may hold a newer title than this dialog.
  const [typed, setTyped] = useState(false);
  const [error, setError] = useState<string>();
  /** Somebody streams on this channel already, and the streamer has not chosen yet. */
  const [taken, setTaken] = useState(false);
  const [stops, setStops] = useState(false);
  const reason = useId();
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    void scene.refresh();
    void goesOnHidden().then((goesOn) => setStops(!goesOn));
    return () => {
      gone.current = true;
    };
  }, []);

  async function start(takeOver: boolean) {
    const camera = preview.tracks.camera?.mediaStreamTrack;
    if (!camera || !state.canJoin || preview.opening || busy) return;
    setBusy(true);
    setError(undefined);
    setTaken(false);
    try {
      if (typed && !(await details.save())) return;
      setTyped(false);
      rememberChoices({ quality, sound });
      const microphone = preview.tracks.microphone?.mediaStreamTrack;
      await publish({ camera, microphone }, quality, takeOver);
      if (gone.current) goLive.controls?.stop();
      // The stream has the tracks now, so closing the dialog must not stop them.
      preview.handOver();
      close();
    } catch (failure) {
      if (isLiveAlready(failure)) setTaken(true);
      else setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  const change = (part: Partial<Quality>) => {
    const next = { ...quality, ...part };
    // Another size or rate starts at its usual bitrate.
    if (!("kbps" in part)) next.kbps = usualBitrate(next.height, next.fps);
    setChoices({ quality: next, sound });
  };
  const edit = (part: { title?: string; category?: string }) => {
    setTyped(true);
    details.change(part);
  };

  return (
    <form
      className="setup"
      aria-label="Before you go live"
      onSubmit={(event) => {
        event.preventDefault();
        void start(false);
      }}
      onPointerDown={preview.wake}
      onKeyDown={preview.wake}
    >
      <fieldset disabled={busy}>
        <DeviceCheck preview={preview} cameraRequired />
      </fieldset>
      {stops && (
        <p className="hint">
          This browser stops your picture while this page is not in view, so keep it open and
          visible. It cannot share your screen for the same reason. Chrome, Edge and Safari can.
        </p>
      )}
      <CameraNote track={preview.tracks.camera?.mediaStreamTrack} wanted={quality} />
      {details.info && (
        <>
          <TitleField
            value={details.info.title}
            disabled={busy}
            onChange={(title) => edit({ title })}
          />
          <CategoryField
            value={details.info.category}
            disabled={busy}
            onChange={(category) => edit({ category })}
          />
        </>
      )}
      <FormError message={details.error} />
      <SceneButtons channel={channel} hint="What viewers see first. You can switch while live." />
      <fieldset disabled={busy}>
        <legend>Picture quality</legend>
        <div className="go-live-quality">
          <label>
            Size
            <select
              value={height}
              onChange={(event) => change({ height: Number(event.target.value) })}
            >
              {HEIGHTS.map((h) => (
                <option key={h} value={h}>
                  {h}p
                </option>
              ))}
            </select>
          </label>
          <label>
            Frames a second
            <select value={fps} onChange={(event) => change({ fps: Number(event.target.value) })}>
              {RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}
                </option>
              ))}
            </select>
          </label>
          <label>
            Bitrate
            <select
              value={quality.kbps}
              onChange={(event) => change({ kbps: Number(event.target.value) })}
            >
              {bitrates(height, fps).map((kbps) => (
                <option key={kbps} value={kbps}>
                  {(kbps / 1000).toFixed(1)} Mbit/s
                  {kbps === usualBitrate(height, fps) ? " (usual)" : ""}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="hint">{qualityHint(quality)}</p>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Microphone sound</legend>
        <label>
          <input
            type="checkbox"
            checked={sound.noiseSuppression}
            onChange={(event) =>
              setChoices({ quality, sound: { ...sound, noiseSuppression: event.target.checked } })
            }
          />
          Noise suppression
        </label>
        <p className="hint">Removes steady noise such as a fan. Turn it off for music.</p>
        <label>
          <input
            type="checkbox"
            checked={sound.echoCancellation}
            onChange={(event) =>
              setChoices({ quality, sound: { ...sound, echoCancellation: event.target.checked } })
            }
          />
          Echo cancellation
        </label>
        <p className="hint">
          Keeps the sound of your speakers out of your stream. Turn it off if you wear headphones.
        </p>
      </fieldset>
      <p id={reason} className="setup-reason quiet" aria-live="polite">
        {waiting}
      </p>
      <FormError message={error} />
      {taken ? (
        <div role="alert" className="go-live-taken">
          <p>
            Your channel is live already, from streaming software or another browser. If you go on,
            viewers see this camera instead. Streaming software that still runs comes back when you
            stop. A stream from another browser ends.
          </p>
          <div className="actions">
            <button className="btn" type="button" onClick={close}>
              Keep the other stream
            </button>
            <button
              className="btn fill"
              type="button"
              disabled={preview.opening}
              onClick={() => void start(true)}
            >
              Replace it with this camera
            </button>
          </div>
        </div>
      ) : (
        <div className="actions">
          {state.retry && (
            <button className="btn" type="button" onClick={preview.start}>
              Try again
            </button>
          )}
          <button
            className="btn fill"
            type="submit"
            disabled={!state.canJoin || preview.opening || busy}
            aria-describedby={waiting ? reason : undefined}
          >
            {busy ? "Going live…" : "Go live"}
          </button>
          <button className="btn" type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
        </div>
      )}
    </form>
  );
}

/** Says when the camera gives less than the streamer picked, as many do. */
function CameraNote({ track, wanted }: { track?: MediaStreamTrack; wanted: Quality }) {
  const { height = 0, frameRate = 0 } = track?.getSettings() ?? {};
  if (!height || !frameRate) return null;
  if (height >= wanted.height && frameRate > wanted.fps * 0.9) return null;
  return (
    <p className="hint">
      Your camera gives {height}p, {Math.round(frameRate)} fps, so viewers get no more detail than
      that.
    </p>
  );
}
