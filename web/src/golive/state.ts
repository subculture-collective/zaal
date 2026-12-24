// The browser stream as the desk shows it. The stream itself (publisher.ts) loads only when the
// streamer opens the dialog; this small store is in the page from the start and outlives a change
// of section.

import type { DeviceKind } from "../stage-devices.ts";
import type { Quality } from "./quality.ts";
import type { Reason } from "./uplink.ts";

export interface Live {
  phase: "live" | "reconnecting";
  pick: Quality;
  /** What is sent now: the pick, or a lower step. */
  quality: Quality;
  reason?: Reason;
  /** Even the lowest step is too much for the connection. */
  stuck: boolean;
  /** The relay asks for nothing: somebody else's stream is likely shown in place of this one. */
  unwatched: boolean;
  /** What reaches the relay, in kilobits a second. */
  kbps: number;
  /** Which devices are on. There is no microphone in a stream that began without one. */
  on: { camera: boolean; microphone?: boolean };
  /** The devices that stopped by themselves. */
  lost: DeviceKind[];
  /** Phones share no screen, and in some browsers the picture stops while the page is hidden. */
  canShare: boolean;
  /** The shared screen, and whether its sound comes with it. */
  screen?: { sound: boolean };
  /** How loud the screen's sound is, from 0 to 100. */
  volume: number;
  overlays: Record<OverlayKind, boolean>;
}

/** What can lie over the picture (overlays.ts). */
export type OverlayKind = "chat" | "alerts";

/** `ended` says why a stream ended that the streamer did not stop. */
export type State = { phase: "idle"; ended?: string } | Live;

/** What the desk can ask of the running stream. */
export interface Controls {
  toggle(kind: DeviceKind): void;
  reopen(kind: DeviceKind): Promise<void>;
  /** Lets the streamer pick a screen or a window to show. Nothing changes if they pick none. */
  share(): Promise<void>;
  unshare(): void;
  volume(percent: number): void;
  overlay(kind: OverlayKind): void;
  /** Draws what viewers get on this canvas, until it is called without one. */
  preview(canvas?: HTMLCanvasElement): void;
  /** Ends the stream. A message says why when the streamer did not ask for it. */
  stop(message?: string): void;
}

let state: State = { phase: "idle" };
let controls: Controls | undefined;
const listeners = new Set<() => void>();

export const goLive = {
  get: (): State => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get controls(): Controls | undefined {
    return controls;
  },
  began(live: Live, by: Controls): void {
    controls = by;
    set(live);
  },
  update(part: Partial<Live>): void {
    if (state.phase !== "idle") set({ ...state, ...part });
  },
  ended(message?: string): void {
    controls = undefined;
    set({ phase: "idle", ended: message });
  },
};

function set(next: State): void {
  state = next;
  for (const listener of listeners) listener();
}
