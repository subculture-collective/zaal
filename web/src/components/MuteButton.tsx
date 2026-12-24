import type { DeviceKind } from "../stage-devices.ts";
import "../styles/setup.css";

/**
 * A button that mutes or turns off. Its name stays the same and `aria-pressed` says whether the
 * mute is on, so a screen reader hears "Mute microphone, pressed" and not a name that flips.
 */
export function MuteButton({
  kind,
  off,
  onToggle,
}: {
  kind: DeviceKind;
  /** The microphone is muted, or the camera is off. */
  off: boolean;
  onToggle: () => void;
}) {
  const name = kind === "camera" ? "Turn camera off" : "Mute microphone";
  const state = kind === "camera" ? "Camera off" : "Muted";
  return (
    <button type="button" className="btn mute" aria-pressed={off} onClick={onToggle}>
      {name}
      {off && <span className="quiet"> · {state}</span>}
    </button>
  );
}
