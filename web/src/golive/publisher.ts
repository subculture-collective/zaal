// The browser stream itself: it encodes the picture (pictures.ts) and the sound (sound.ts),
// publishes them to the relay as the streamer's own channel, and keeps that going until the
// streamer stops. It lowers the quality when the connection cannot carry it (uplink.ts), renews the
// relay token (permit.ts) and connects again after a drop. The desk loads this file with the dialog,
// and reads the store in state.ts.
//
// The channel looks the same to everything behind the relay as one from streaming software: H.264
// and AAC (or Opus), a keyframe a second, one video and one audio track.

import * as Moq from "@moq/net";
import { Audio, Broadcast, Hang, Signals, Video } from "@moq/publish";
import { permissionDenied, watchPermission } from "../../player/dial.ts";
import { retryDelay } from "../../player/renew.ts";
import { accessFromError, type DeviceKind } from "../stage-devices.ts";
import { openOverlay } from "./overlays.ts";
import { Permit } from "./permit.ts";
import { type Overlay, Pictures } from "./pictures.ts";
import { AUDIO_KBPS, pictureSize, type Quality, widthOf } from "./quality.ts";
import { Relay } from "./relay.ts";
import { scene } from "./scene.ts";
import { Sound } from "./sound.ts";
import { goLive, type Live, type OverlayKind } from "./state.ts";
import { audioCodec, goesOnHidden } from "./support.ts";
import { type Second, Uplink } from "./uplink.ts";

export { isLiveAlready } from "./permit.ts";

export interface Media {
  camera: MediaStreamTrack;
  /** Without one the stream has a silent sound track, which the recorder and packager wait for. */
  microphone?: MediaStreamTrack;
}

/** This stream's section of the catalog (services/recorder reads `started`). */
const SECTION = "tv.subcult.zaal";
const KEYFRAME = Moq.Clock.Duration.millis(1000);
/**
 * How far back the relay can ask. After a drop it asks for all of it, before viewers get a new
 * picture, so it is less than the library's 30 seconds. It fills a gap this long in the recording.
 */
const MAX_AGE = Moq.Clock.Duration.secs(10);
/** How long the encoders may take to say what they send. */
const SETTLE_MS = 8_000;
/** How long to try again after the connection drops. */
const RECONNECT_MS = 60_000;
/** Timers stop while a computer sleeps. A browser holds one in a hidden tab for up to a minute. */
const ASLEEP_MS = 90_000;
/** The relay asks for nothing for this many seconds: it plays another stream on this channel. */
const UNWATCHED = 10;
/** How often the channel's scene is read, in seconds. Another control may have changed it. */
const SCENE_EVERY = 3;

const NO_SCENE =
  "Your channel's scene could not be read, so viewers might see your camera too early. Check your connection and try again.";
const NOT_ENCODED = "This computer could not encode the picture. Pick a lower quality.";
const UNREACHABLE =
  "The streaming server cannot be reached. Check your connection. A network that blocks WebSocket also stops this.";
const NOT_PERMITTED =
  "The browser blocks this site from your local network, where the streaming server is. Allow it in your browser's site settings, then try again.";

/**
 * Goes live, and resolves once viewers can find the stream. Rejects with what to tell the
 * streamer, and leaves the tracks running; once live, the stream owns them.
 */
export async function publish(media: Media, pick: Quality, takeOver: boolean): Promise<void> {
  watchPermission();
  // The scene first: a camera behind "Starting Soon" must not show for a moment.
  await scene.refresh();
  if (!scene.sure()) throw new Error(NO_SCENE);
  const permit = await Permit.request(takeOver);
  const canShare = "getDisplayMedia" in navigator.mediaDevices && (await goesOnHidden());
  const stream = new Publisher(media, pick, permit, await audioCodec(), canShare);
  try {
    await stream.begin();
  } catch (error) {
    stream.abandon();
    throw error;
  }
}

class Publisher {
  readonly #media: Media;
  readonly #permit: Permit;
  readonly #uplink: Uplink;
  readonly #pick: Quality;
  readonly #canShare: boolean;
  readonly #origin = new Moq.Origin.Producer();
  readonly #announce = new Signals.Signal(false);
  readonly #pictures: Pictures;
  readonly #sound: Sound;
  readonly #heard: Signals.Signal<Audio.Source | undefined>;
  readonly #capture: { video: Video.Capture; audio: Audio.Capture };
  readonly #broadcast: Broadcast;
  readonly #video: Video.Encoder;
  readonly #audio: Audio.Encoder;
  readonly #overlays = new Map<OverlayKind, Overlay>();
  #shared: MediaStream | undefined;
  #volume = 100;
  #relay: Relay | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #over = false;
  #lost = new Set<DeviceKind>();
  #unwatched = 0;
  #seconds = 0;
  /** When the last tick was, by the clock that goes on while the computer sleeps. */
  #awake = Date.now();
  #last = { at: 0, arrived: 0, encoded: 0, frames: 0, skipped: 0 };
  /** What arrives in a second, in kbit/s, over the last few of them. */
  #rate = 0;

  constructor(
    media: Media,
    pick: Quality,
    permit: Permit,
    codec: "aac" | "opus",
    canShare: boolean,
  ) {
    this.#pick = pick;
    this.#canShare = canShare;
    this.#permit = permit;
    this.#uplink = new Uplink(pick);
    this.#media = media;
    this.#pictures = new Pictures(media.camera, pick, {
      scene: scene.get,
      overlays: () => [...this.#overlays.values()],
    });
    this.#sound = new Sound(media.microphone);
    this.#heard = new Signals.Signal<Audio.Source | undefined>(this.#sound.track);
    this.#capture = {
      video: new Video.Capture({ source: this.#pictures.source }),
      audio: new Audio.Capture({ source: this.#heard }),
    };
    this.#broadcast = new Broadcast({
      origin: this.#origin,
      name: Moq.Path.from(permit.broadcast),
      enabled: true,
      announce: this.#announce,
      onDemand: "off",
      maxAge: MAX_AGE,
    });
    this.#video = new Video.Encoder("video", {
      broadcast: this.#broadcast,
      capture: this.#capture.video,
      config: videoConfig(pick),
    });
    this.#audio = new Audio.Encoder("audio", {
      broadcast: this.#broadcast,
      capture: this.#capture.audio,
      config: { codec: { mime: codec, bitrate: AUDIO_KBPS * 1000 } },
    });
  }

  async begin(): Promise<void> {
    await this.#settled();
    this.#mark();
    await this.#dial().catch(() => {
      throw new Error(permissionDenied() ? NOT_PERMITTED : UNREACHABLE);
    });
    // Listed only now, so that nobody finds a channel without its tracks.
    this.#announce.set(true);
    for (const kind of ["camera", "microphone"] as const) this.#watch(kind);
    this.#count(0);
    this.#awake = Date.now();
    this.#timer = setInterval(() => this.#tick(), 1000);
    goLive.began(this.#snapshot(), {
      toggle: (kind) => this.#toggle(kind),
      reopen: (kind) => this.#reopen(kind),
      share: () => this.#share(),
      unshare: () => this.#unshare(),
      volume: (percent) => {
        this.#volume = percent;
        this.#sound.volume(percent);
        goLive.update({ volume: percent });
      },
      overlay: (kind) => this.#overlay(kind),
      preview: (canvas) => this.#pictures.show(canvas),
      stop: (message) => this.#stop(message),
    });
  }

  /** Gives up before going live. The tracks stay with the dialog. */
  abandon(): void {
    this.#over = true;
    this.#release();
  }

  /** Waits until both encoders have said what they send, so that viewers get a whole catalog. */
  async #settled(): Promise<void> {
    const deadline = Date.now() + SETTLE_MS;
    while (!this.#video.out.catalog.peek() || !this.#audio.out.catalog.peek()) {
      if (this.#video.out.error.peek()) throw new Error(NOT_ENCODED);
      if (this.#audio.out.error.peek())
        throw new Error("This browser could not encode the sound. Reload the page and try again.");
      if (Date.now() > deadline) throw new Error(this.#missing());
      await sleep(50);
    }
  }

  /** What to tell the streamer when an encoder says nothing. It gives no error of its own then. */
  #missing(): string {
    if (this.#video.out.catalog.peek())
      return "This browser gives no sound. Reload the page and try again.";
    if (this.#pictures.seen) return NOT_ENCODED;
    return "The camera gives no picture. Close other apps that use it and try again.";
  }

  /** What the catalog says beside the tracks: when this stream started, and the right time. */
  #mark(): void {
    const ahead = this.#permit.clockAhead;
    const started = new Date(Date.now() - ahead).toISOString();
    this.#broadcast.catalog.mutate((catalog) => {
      (catalog as Record<string, unknown>)[SECTION] = { started };
      const clock = catalog.sync?.clock;
      // Viewers' delay, the parts' dates in LL-HLS and the recording's times come from this
      // computer's clock. A small error is the request's own time, and stays.
      if (clock && Math.abs(ahead) > 1000)
        clock.wall = Hang.Catalog.u53(
          Math.round(clock.wall - (ahead * (clock.timescale ?? 1_000_000)) / 1000),
        );
    });
  }

  async #dial(): Promise<void> {
    const relay = await Relay.dial(
      this.#permit.relayUrl,
      await this.#permit.fresh(),
      this.#origin.consume(),
    ).catch((error) => {
      this.#permit.expire();
      throw error;
    });
    if (this.#over) return relay.close();
    this.#relay = relay;
    this.#pace();
    // A hidden tab's timer may run once a minute, and its encoders go on. So sending also ticks.
    relay.onsend = () => {
      if (performance.now() - this.#last.at >= 1000) queueMicrotask(() => this.#tick());
    };
    void relay.closed().then(() => {
      if (this.#relay === relay) void this.#dropped();
    });
  }

  async #dropped(): Promise<void> {
    this.#relay = undefined;
    if (this.#over) return;
    // Taking the channel back without being asked would cut off the stream that has it now.
    if (this.#unwatched >= UNWATCHED) {
      this.#stop(
        "Your stream ended. Another stream seems to be live on your channel. Go live again to replace it.",
      );
      return;
    }
    goLive.update({ phase: "reconnecting" });
    const deadline = Date.now() + RECONNECT_MS;
    for (let failures = 1; !this.#over; failures++) {
      try {
        await this.#dial();
        this.#uplink.reconnected();
        this.#count(0);
        return goLive.update({ phase: "live" });
      } catch {
        if (this.#permit.refused) return this.#stop(this.#permit.refused);
        if (Date.now() > deadline)
          return this.#stop(
            "Your connection was lost for more than a minute, so your stream ended. Check your network, then go live again.",
          );
        await Promise.race([sleep(retryDelay(failures) / 2), online()]);
      }
    }
  }

  #tick(): void {
    if (this.#over || performance.now() - this.#last.at < 900) return;
    const slept = Date.now() - this.#awake > ASLEEP_MS;
    this.#awake = Date.now();
    if (slept) {
      this.#stop(
        "This computer was asleep, so your stream ended. Keep it awake and its lid open while you are live.",
      );
      return;
    }
    void this.#renew();
    if (++this.#seconds % SCENE_EVERY === 0) void scene.refresh();
    this.#pictures.refresh();
    this.#sound.resume();
    const relay = this.#relay;
    if (!relay) return;
    const { arrived, waiting } = relay.measure();
    const second = this.#count(arrived, waiting);
    const idle = !second.waiting && second.encoded > 20 && second.arrived < second.encoded / 4;
    this.#unwatched = idle ? this.#unwatched + 1 : 0;
    this.#uplink.note(second);
    if (this.#uplink.dead) relay.close();
    if (this.#video.out.error.peek() && !this.#uplink.failed()) {
      this.#stop(
        "This computer could not go on encoding the picture. Close other apps, then go live again.",
      );
      return;
    }
    // Opening the microphone again starts a new encoder.
    if (this.#audio.out.error.peek()) this.#lost.add("microphone");
    this.#apply();
    this.#rate += (second.arrived - this.#rate) / 3;
    this.#pace(second.waiting ? this.#rate : undefined);
    goLive.update({ ...this.#snapshot(), kbps: Math.round(second.arrived) });
  }

  async #renew(): Promise<void> {
    const renewed = await this.#permit.keep();
    if (this.#over) return;
    if (this.#permit.refused) this.#stop(this.#permit.refused);
    else if (renewed) await this.#relay?.renew(this.#permit.token);
  }

  /** Notes the totals, and returns what happened since the last call as one second's worth. */
  #count(arrived: number, waiting = false): Second {
    const { frames, bytes, skipped } = this.#video.out.stats.peek();
    const encoded = bytes + this.#audio.out.stats.peek().bytes;
    const last = this.#last;
    const at = performance.now();
    this.#last = { at, arrived, encoded, frames, skipped };
    const seconds = Math.max(1, at - last.at) / 1000;
    const missed = Math.max(0, skipped - last.skipped);
    const kbps = (bytes: number) => (Math.max(0, bytes) * 8) / 1000 / seconds;
    return {
      encoded: kbps(encoded - last.encoded),
      arrived: kbps(arrived - last.arrived),
      waiting,
      skipped: missed / Math.max(1, missed + frames - last.frames),
    };
  }

  /** Sets the encoder to the uplink's quality, if that changed. */
  #apply(): void {
    const wanted = videoConfig(this.#uplink.quality);
    const now = this.#video.config.peek();
    if (now?.maxBitrate !== wanted.maxBitrate || now?.maxPixels !== wanted.maxPixels)
      this.#video.config.set(wanted);
  }

  /** Lets the relay connection hold what the stream makes, or less when the network takes less. */
  #pace(most = Number.POSITIVE_INFINITY): void {
    this.#relay?.pace(Math.min(this.#uplink.quality.kbps + AUDIO_KBPS, most));
  }

  #snapshot(): Live {
    const { quality, reason, stuck } = this.#uplink;
    const { camera, microphone } = this.#media;
    return {
      phase: "live",
      pick: this.#pick,
      quality,
      reason,
      stuck,
      unwatched: this.#unwatched >= UNWATCHED,
      kbps: 0,
      on: { camera: camera.enabled, microphone: microphone?.enabled },
      lost: [...this.#lost],
      canShare: this.#canShare,
      screen: this.#shared && { sound: this.#shared.getAudioTracks().length > 0 },
      volume: this.#volume,
      overlays: { chat: this.#overlays.has("chat"), alerts: this.#overlays.has("alerts") },
    };
  }

  /** A track that is off sends black pictures or silence, so the stream itself goes on. */
  #toggle(kind: DeviceKind): void {
    const track = this.#media[kind];
    if (track) track.enabled = !track.enabled;
    goLive.update({ on: this.#snapshot().on });
  }

  /** Notes when a device goes: unplugged, or its permission withdrawn. stop() does not count. */
  #watch(kind: DeviceKind): void {
    const track = this.#media[kind];
    track?.addEventListener("ended", () => {
      if (this.#over || this.#media[kind] !== track) return;
      this.#lost.add(kind);
      if (kind === "camera") this.#pictures.camera();
      goLive.update({ lost: [...this.#lost] });
    });
  }

  /** Opens a device that went. Rejects when the browser does not give it. */
  async #reopen(kind: DeviceKind): Promise<void> {
    const old = this.#media[kind];
    // Without the device's id: the one that went may not come back.
    const constraints = { ...old?.getConstraints(), deviceId: undefined };
    const stream = await navigator.mediaDevices
      .getUserMedia(kind === "camera" ? { video: constraints } : { audio: constraints })
      .catch((error) => {
        throw new Error(
          accessFromError(error) === "denied"
            ? `The ${kind} is blocked. Allow it in your browser's site settings, then try again.`
            : `The ${kind} did not start. Plug it in or close the app that uses it, then try again.`,
        );
      });
    const [track] = stream.getTracks();
    // Over, or a second Try again was faster.
    if (this.#over || !this.#lost.has(kind)) return track.stop();
    old?.stop();
    track.enabled = old?.enabled ?? true;
    this.#media[kind] = track;
    if (kind === "camera") this.#pictures.camera(track);
    else {
      this.#sound.microphone(track);
      if (this.#audio.out.error.peek()) this.#heard.set(this.#sound.renew());
    }
    this.#lost.delete(kind);
    this.#watch(kind);
    goLive.update({ lost: [...this.#lost], on: this.#snapshot().on });
  }

  /** Shows a screen or a window that the streamer picks. */
  async #share(): Promise<void> {
    const { width, height } = pictureSize(this.#pick.height, false);
    const wanted = {
      video: { frameRate: this.#pick.fps, width: { max: width }, height: { max: height } },
      // What a browser does to a voice takes music and games apart.
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      // The desk itself would show its own picture in its own picture.
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
      systemAudio: "include",
    };
    const stream = await navigator.mediaDevices.getDisplayMedia(wanted).catch((error) => {
      if (accessFromError(error) !== "denied")
        throw new Error("The screen could not be shared. Try again.");
      // The streamer picked nothing. Only the system's own refusal needs words.
      if (!/system/i.test(error.message)) return;
      throw new Error(
        "Your computer does not let this browser record the screen. Allow it in the computer's privacy settings, then try again.",
      );
    });
    if (!stream) return;
    if (this.#over) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.#unshare();
    this.#shared = stream;
    const [picture] = stream.getVideoTracks();
    // The browser's own "Stop sharing" button, or a window that closed.
    picture.addEventListener("ended", () => {
      if (this.#shared === stream) this.#unshare();
    });
    this.#pictures.screen(picture);
    this.#sound.screen(stream.getAudioTracks()[0]);
    goLive.update({ screen: this.#snapshot().screen });
  }

  #unshare(): void {
    for (const track of this.#shared?.getTracks() ?? []) track.stop();
    this.#shared = undefined;
    this.#pictures.screen();
    this.#sound.screen();
    goLive.update({ screen: undefined });
  }

  /** Lays the chat or the alerts over the picture, or takes them off. */
  #overlay(kind: OverlayKind): void {
    const open = this.#overlays.get(kind);
    open?.close();
    if (open) this.#overlays.delete(kind);
    else this.#overlays.set(kind, openOverlay(kind, this.#permit.broadcast));
    goLive.update({ overlays: this.#snapshot().overlays });
  }

  #stop(message?: string): void {
    if (this.#over) return;
    this.#over = true;
    clearInterval(this.#timer);
    this.#unshare();
    this.#release();
    this.#media.camera.stop();
    this.#media.microphone?.stop();
    goLive.ended(message);
  }

  #release(): void {
    this.#permit.end();
    // The broadcast first: the relay then tells viewers that the stream ended.
    this.#video.close();
    this.#audio.close();
    this.#broadcast.close();
    this.#pictures.close();
    for (const overlay of this.#overlays.values()) overlay.close();
    this.#capture.video.close();
    this.#capture.audio.close();
    this.#sound.close();
    this.#relay?.close();
    this.#relay = undefined;
  }
}

function videoConfig({ height, fps, kbps }: Quality): Video.Config {
  return {
    codec: "avc1",
    maxPixels: widthOf(height) * height,
    maxBitrate: kbps * 1000,
    frameRate: fps,
    join: KEYFRAME,
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Resolves when the browser says the network is back. */
const online = () =>
  new Promise<void>((resolve) => addEventListener("online", () => resolve(), { once: true }));
