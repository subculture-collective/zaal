// The camera and microphone controls of the Stage page: two buttons that turn each off, and a
// select for each device. The setup (DeviceSetup.tsx) and the room share them, so a person
// meets the same controls before and after joining.

import { useId } from "react";
import {
  type Choice,
  type DeviceKind,
  deviceChoices,
  rememberedDevice,
  selectedDevice,
} from "../stage-devices.ts";
import type { StageTile } from "../stage-room.ts";
import { MuteButton } from "./MuteButton.tsx";
import { useDeviceList } from "./useDevicePreview.ts";

export function DeviceSelect({
  kind,
  choices,
  value,
  onChange,
}: {
  kind: DeviceKind;
  choices: Choice[];
  value: string;
  onChange: (id: string) => void;
}) {
  const id = useId();
  return (
    <>
      <label htmlFor={id}>{kind === "camera" ? "Camera" : "Microphone"}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
    </>
  );
}

/** In the room: mute, camera off, and a device for each, all live. */
export function DeviceControls({
  me,
  has,
  active,
  onToggle,
  onSwitch,
}: {
  /** Your own tile, which knows what you have off. */
  me: StageTile | undefined;
  /** Which of the two you publish; one you joined without has no control. */
  has: Record<DeviceKind, boolean>;
  active: Record<DeviceKind, string>;
  onToggle: (kind: DeviceKind) => void;
  onSwitch: (kind: DeviceKind, id: string) => void;
}) {
  const { list } = useDeviceList();
  return (
    <section className="row devices" aria-label="Your camera and microphone">
      {(["microphone", "camera"] as const).map((kind) => {
        if (!has[kind]) return null;
        const choices = deviceChoices(list, kind);
        return (
          <span className="device" key={kind}>
            <MuteButton
              kind={kind}
              off={kind === "camera" ? !!me?.cameraOff : !!me?.micMuted}
              onToggle={() => onToggle(kind)}
            />
            <DeviceSelect
              kind={kind}
              choices={choices}
              value={selectedDevice(choices, active[kind], rememberedDevice(kind))}
              onChange={(id) => onSwitch(kind, id)}
            />
          </span>
        );
      })}
    </section>
  );
}
