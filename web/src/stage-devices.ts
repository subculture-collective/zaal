// What the Stage setup holds apart from React: the device lists the browser gives, the remembered
// choice, the level meter's maths, and what the setup says about joining. The page is
// components/DeviceSetup.tsx; the camera and microphone themselves are components/useDevicePreview.ts.

export type DeviceKind = "camera" | "microphone";

/** The part of a browser's MediaDeviceInfo this page reads. */
export interface DeviceInfo {
  deviceId: string;
  kind: string;
  label: string;
}

export interface Choice {
  id: string;
  label: string;
}

const inputKind: Record<DeviceKind, string> = { camera: "videoinput", microphone: "audioinput" };

/** The livekit-client name of a kind of device, for `room.switchActiveDevice`. */
export const lkKind = (kind: DeviceKind): "videoinput" | "audioinput" =>
  kind === "camera" ? "videoinput" : "audioinput";

const noun: Record<DeviceKind, string> = { camera: "Camera", microphone: "Microphone" };

/**
 * The inputs of one kind, to pick from. A browser gives labels only after permission, so an
 * unnamed one is "Camera 2". Windows lists a "communications" copy of the default microphone,
 * which is left out.
 */
export function deviceChoices(list: readonly DeviceInfo[], kind: DeviceKind): Choice[] {
  return list
    .filter((d) => d.kind === inputKind[kind] && d.deviceId !== "communications")
    .map((d, i) => ({ id: d.deviceId, label: d.label.trim() || `${noun[kind]} ${i + 1}` }));
}

/**
 * The id the select shows: the device in use when the list has it, else the remembered one,
 * else the first. A remembered device that is gone falls back to the default this way.
 */
export function selectedDevice(
  choices: readonly Choice[],
  current: string | undefined,
  remembered: string | null,
): string {
  for (const id of [current, remembered]) {
    if (id && choices.some((c) => c.id === id)) return id;
  }
  return choices[0]?.id ?? "";
}

/** The loudness of one read of an analyser's time-domain bytes (silence is 128), from 0 to 1. */
export function levelOf(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const centred = (samples[i] - 128) / 128;
    sum += centred * centred;
  }
  // Speech sits well below full scale, so the meter would barely move on the plain value.
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}

export type Access = "asking" | "ready" | "denied" | "missing" | "busy" | "error";

/** How a failed getUserMedia reads to the person: blocked, no device, in use, or something else. */
export function accessFromError(error: unknown): Access {
  const name =
    typeof error === "object" && error !== null && "name" in error ? String(error.name) : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
    case "PermissionDeniedError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "missing";
    case "NotReadableError":
    case "AbortError":
    case "TrackStartError":
      return "busy";
    default:
      return "error";
  }
}

export interface Setup {
  /** What the browser said of each device. */
  camera: Access;
  microphone: Access;
}

export interface SetupState {
  canJoin: boolean;
  /** Whether a Try again button helps: something is not ready and nothing is being asked. */
  retry: boolean;
  /** What to tell the person, or "" when both devices are ready. */
  reason: string;
}

function problem(kind: DeviceKind, access: Access): string {
  switch (access) {
    case "denied":
      return `The ${kind} is blocked. Allow it in your browser's site settings, then press Try again.`;
    case "missing":
      return `No ${kind} was found. Plug one in, then press Try again.`;
    case "busy":
      return `The ${kind} would not start. Close any other app that uses it, then press Try again.`;
    default:
      return `The ${kind} did not start. Press Try again.`;
  }
}

/** Whether Join is allowed, and what the setup says: audio only, video only, or why not. */
export function setupState({ camera, microphone }: Setup): SetupState {
  if (camera === "asking" || microphone === "asking") {
    return { canJoin: false, retry: false, reason: "Checking your camera and microphone…" };
  }
  if (camera === "ready" && microphone === "ready") {
    return { canJoin: true, retry: false, reason: "" };
  }
  if (camera === "ready" || microphone === "ready") {
    const [missing, access, what] =
      camera === "ready"
        ? (["microphone", microphone, "video only"] as const)
        : (["camera", camera, "audio only"] as const);
    return {
      canJoin: true,
      retry: true,
      reason: `${problem(missing, access)} Or join with ${what}.`,
    };
  }
  const both: Record<string, string> = {
    denied:
      "The camera and microphone are blocked. Allow them in your browser's site settings, then press Try again.",
    missing: "No camera or microphone was found. Plug one in, then press Try again.",
  };
  return {
    canJoin: false,
    retry: true,
    reason:
      camera === microphone && both[camera]
        ? both[camera]
        : `${problem("camera", camera)} ${problem("microphone", microphone)}`,
  };
}

/** As setupState, for a stream from this browser: it needs the camera, and can do without sound. */
export function goLiveState(setup: Setup): SetupState {
  const state = setupState(setup);
  // Only one of the two is ready otherwise.
  if (!state.canJoin || state.reason === "") return state;
  return setup.camera === "ready"
    ? { ...state, reason: `${problem("microphone", setup.microphone)} Or go live without sound.` }
    : { ...state, canJoin: false, reason: problem("camera", setup.camera) };
}

/** The keys this page keeps the chosen devices under, in this browser. */
export const deviceKeys: Record<DeviceKind, string> = {
  camera: "zaal-stage-camera",
  microphone: "zaal-stage-microphone",
};

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem">;

/** The device chosen last time, or null. Storage can be missing or throw (private windows). */
export function rememberedDevice(kind: DeviceKind, storage: Reader = localStorage): string | null {
  try {
    const saved = storage.getItem(deviceKeys[kind]);
    return saved ? saved : null;
  } catch {
    return null;
  }
}

export function rememberDevice(kind: DeviceKind, id: string, storage: Writer = localStorage): void {
  try {
    storage.setItem(deviceKeys[kind], id);
  } catch {
    // Kept for this page only.
  }
}
