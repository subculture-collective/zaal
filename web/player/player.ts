// The player's own interface. It knows nothing about any protocol: an engine
// does the playing, so MoQ, LL-HLS and WebRTC (the Stage room) engines share it.
import type { TransportCause } from "./dial.ts";
import type { HlsAddress } from "./hlsurl.ts";
import { renewDelay } from "./renew.ts";

/** Delivery tier, as in section 2 of docs/architecture-plan.md. */
export type Tier = "stage" | "live" | "fallback";

/** The connection that is carrying the active picture, when the player can tell. */
export type Transport = "webtransport" | "websocket" | "ll-hls" | "unknown";

/** The transport a view settled on, and what kept it off a better one. */
export interface Delivery {
  transport: Exclude<Transport, "unknown">;
  /** Unset on WebTransport, the best there is. */
  cause?: TransportCause;
  /** The MoQ relay, when the session names it. */
  relay?: string;
}

/**
 * How a relay was lost:
 * - `closed`: the session ended, and a new connection to the relay did not get through.
 * - `unreachable`: the relay stopped sending without a word, or never answered.
 */
export type RelayLoss = "closed" | "unreachable";

/** The player left a relay. */
export interface RelaySwitch {
  from: string;
  /** Unset when no other relay took over. */
  to?: string;
  /**
   * `slow`: the picture stuttered although the relay answered. `moved`: the control plane named
   * another relay when the token was renewed.
   */
  cause: RelayLoss | "slow" | "moved";
}

/** A video rendition. Size and bitrate are whatever the stream declares. */
export interface Rung {
  id: string;
  width?: number;
  height?: number;
  /** Bits per second. */
  bitrate?: number;
}

export interface Latency {
  /** How far the picture on screen trails the live edge, in milliseconds. */
  ms: number;
  /** The delay the engine is aiming for, in milliseconds. */
  targetMs: number;
}

export interface PlayerError {
  /** `unsupported`: this browser cannot play the stream. `connection`: the session failed. */
  code: "unsupported" | "connection";
  message: string;
  /** There is no picture, and the engine may not get one: the player should try another tier. */
  fatal: boolean;
}

/**
 * Why the player is on its tier:
 * - `start`: MoQ, the default.
 * - `unsupported`: the browser has no WebTransport or no VideoDecoder, or can decode none of
 *   the MoQ renditions.
 * - `timeout`: MoQ showed no picture within 1.5 s of the start.
 * - `error`: the MoQ session failed and will not recover on its own, or its relay was lost and
 *   no other took over.
 * - `stalls`: the MoQ picture stalled three times within 30 s, or for 2 s at once.
 * - `full`: every relay the viewer may use is full, as the session said.
 * - `retry`: back on MoQ after a fallback.
 * - `seat`: in the front row, watching the Stage room directly.
 * - `left`: back on MoQ (or LL-HLS without WebTransport) after the front row: the viewer
 *   left, the room dropped them, or the seat lapsed.
 */
export type TierReason =
  | "start"
  | "unsupported"
  | "timeout"
  | "error"
  | "stalls"
  | "full"
  | "retry"
  | "seat"
  | "left";

export interface TierChange {
  tier: Tier;
  reason: TierReason;
}

/** How long something took, in milliseconds. */
export interface Duration {
  ms: number;
}

/** Whether the player can join the front row now. */
export interface FrontRowOffer {
  available: boolean;
}

export interface PlayerEvents {
  tier: TierChange;
  /** Actual transport of the active tier. `unknown` covers a live connection before it settles. */
  transport: Transport;
  /** The same once it has settled, with what kept the view off a better one. */
  delivery: Delivery;
  /** Only with a session that names its relays. */
  relay: RelaySwitch;
  /** Whether the stream's Stage room is live with a seat free; see `joinFrontRow`. */
  frontRow: FrontRowOffer;
  rung: Rung;
  rungs: Rung[];
  latency: Latency;
  error: PlayerError;
  /** From the start until the first picture moves. */
  startup: Duration;
  /** A picture that stalled while it should have played moves again, after this long. */
  rebuffer: Duration;
}

/** The events an engine reports; the player reports the rest itself. */
export type EngineEvents = Omit<
  PlayerEvents,
  "tier" | "delivery" | "relay" | "frontRow" | "startup" | "rebuffer"
>;

export type Emit = <E extends keyof EngineEvents>(type: E, value: EngineEvents[E]) => void;

/** Where to reach the relay, and for how long. */
export interface RelayGrant {
  /** The relay URL, carrying any token as its `jwt` query parameter. */
  url: string;
  /** How long the token lasts from when it was fetched, in milliseconds. Unset: forever. */
  ttlMs?: number;
  /** The broadcast's LL-HLS playlist, for the fallback tier. */
  hlsUrl?: string;
  /** How long `hlsUrl` works from when it was fetched, in milliseconds. Unset: forever. */
  hlsTtlMs?: number;
  /** The relay's ID, when there are several to choose from. */
  relay?: string;
  /** The ID of the CDN in `hlsUrl`, when there are several to choose from. */
  cdn?: string;
  /**
   * Set when every relay is full: play `hlsUrl` and do not connect to `url`, and ask again after
   * this long.
   */
  moqRetryMs?: number;
}

/** What the player tells the session about relays and CDNs. */
export interface RelayAsk {
  /** The relay it is on, to stay there. */
  relay?: string;
  /** The picture stutters on that relay, so another is wanted if one has room. */
  slow?: boolean;
  /** Relays it lost in the last few minutes, to be given another. */
  failed?: string[];
  /** The CDN of its LL-HLS playlist, and those it lost, in the same way. */
  cdn?: string;
  failedCdns?: string[];
  /** It needs only `hlsUrl`, and will not connect to the relay. */
  hlsOnly?: boolean;
}

/** A seat in the front row: a place in the stream's Stage room that only watches. */
export interface StageSeat {
  /** LiveKit's signalling URL. */
  url: string;
  /** Joins the room as a hidden subscriber. */
  token: string;
  /** Gives the seat back. */
  release(): void;
}

/** The front-row seats of one stream, as the control plane hands them out. */
export interface FrontRow {
  /** Whether the stream's Stage room is live with a seat free. */
  available(): Promise<boolean>;
  /**
   * Takes a seat, or throws with the reason, such as a full front row. `lost` is called if
   * the seat lapses while held.
   */
  take(lost: () => void): Promise<StageSeat>;
}

export interface PlayerOptions {
  /** A relay that needs no token. Give this or `session`. */
  relayUrl?: string;
  /**
   * Fetches the relay URL with a fresh token, for a relay that needs one. The player calls it
   * at start and again before each token expires, and switches to the new token without
   * stopping the picture. When the grants name their relay, it also calls it to replace a relay
   * it lost.
   */
  session?: (ask: RelayAsk) => Promise<RelayGrant>;
  /** Broadcast name on the relay, for example `test.hang`. */
  broadcast: string;
  /**
   * The broadcast's LL-HLS playlist, for the fallback tier. Unset: the one `session` returns.
   * With neither, the player stays on MoQ.
   */
  hlsUrl?: string;
  /** Default false. Browsers play no sound until the viewer has interacted with the page. */
  muted?: boolean;
  /** 0 to 1, default 1. */
  volume?: number;
  /** Seats in the stream's Stage room. Unset: no front row. */
  frontRow?: FrontRow;
}

/** What an engine is started with. */
export interface EngineOptions {
  /** Called at start and whenever the engine needs a new token. */
  relay: () => Promise<RelayGrant>;
  /**
   * The LL-HLS playlist, asked for again when its URL is due for renewal, or when the CDN `lost`
   * stopped answering.
   */
  hls: (lost?: string) => Promise<HlsAddress>;
  broadcast: string;
  muted: boolean;
  volume: number;
  /**
   * The engine calls this with `playing` when a picture first moves and when it moves again
   * after a stall, and with `stalled` when it stops moving while it should be playing.
   */
  playback: (state: "playing" | "stalled") => void;
  /** The engine calls this when the relay it was granted by name does not answer any more. */
  lost: (cause: RelayLoss) => void;
  /** The stage engine's seat. */
  seat?: StageSeat;
}

/** One way of playing a broadcast. It starts playing as soon as it is created. */
export interface Engine {
  readonly tier: Tier;
  setPaused(paused: boolean): void;
  setAudio(muted: boolean, volume: number): void;
  setRung(rung: Rung | undefined): void;
  setPlaybackRate(rate: number): void;
  /**
   * Keeps decoding and drawing while the page does not show the picture, because something
   * else does, such as a picture-in-picture window. Only an engine that would stop has it.
   */
  keepDrawing?(keep: boolean): void;
  /** What keeps the MoQ engine off WebTransport, as far as it can tell now. */
  transportCause?(): TransportCause;
  /** Asks for a relay again and moves to it, keeping the last frame up until it plays. */
  changeRelay?(): void;
  /**
   * Moves to the relay of `grant`, playing on until the new connection sees the broadcast. False
   * when it does not in time: the engine stays where it is. The next `playing` after true is the
   * new relay's.
   */
  moveTo?(grant: RelayGrant): Promise<boolean>;
  /** The capture wall-clock time of the frame on screen, in Unix milliseconds. */
  wallClock(): number | undefined;
  /** Stops playing and removes what the engine added to the container. */
  close(): void;
}

/** Creates an engine that renders into `container` and reports through `emit`. */
export type EngineFactory = (container: HTMLElement, options: EngineOptions, emit: Emit) => Engine;

/** The engines a player chooses between. */
export interface Engines {
  live: EngineFactory;
  fallback: EngineFactory;
  /** What this browser lacks to play the live tier, or undefined when it can. */
  liveLacks: () => TransportCause | undefined;
  /** Watches the stream's Stage room, for the front row. */
  stage?: EngineFactory;
}

const START_TIMEOUT_MS = 1_500;
const STALLS = 3;
const STALL_WINDOW_MS = 30_000;
const LONG_STALL_MS = 2_000;
// How long an engine started behind the one on screen may take to show a picture.
const TRIAL_TIMEOUT_MS = 10_000;
const RETRY_FIRST_MS = 10_000;
const RETRY_MAX_MS = 300_000;
// How often to ask whether the front row has a seat free.
const FRONT_ROW_POLL_MS = 5_000;
// How long a relay or a CDN that was lost is not asked for again.
const FAILED_MS = 180_000;
// All of a dead relay's viewers find out within a second or so of each other, and each asks the
// control plane for another. They wait a random part of this first, so 10,000 of them ask at
// about 3,300 a second.
const SPREAD_MS = 3_000;
// A slow relay's viewers stutter at different moments, so they need less spreading.
const SLOW_SPREAD_MS = 1_000;
// How long a player that asked for a faster relay does not ask again. Its own link may be what is
// slow, and then no relay is faster.
const SLOW_AGAIN_MS = 300_000;
// How long the next relay has to show a picture, from when it is asked for.
const MOVE_TIMEOUT_MS = 3_000;
// An engine started behind the one on screen: playing, silent and invisible.
const HIDDEN = "position: absolute; inset: 0; opacity: 0; pointer-events: none";

interface Slot {
  engine: Engine;
  layer: HTMLElement;
  /** Why it was started; reported when it reaches the screen. */
  reason: TierReason;
  /** A trial records its result without changing the active player's readout. */
  transport: Transport;
  /** The front-row seat it holds, given back when it is shut. */
  seat?: StageSeat;
  /** The relay it was last granted. */
  relay?: string;
  /** It has shown a picture. */
  played: boolean;
}

/** A relay found lost or slow, until a picture moves again or the player gives up on relays. */
interface Move {
  from: string;
  cause: RelayLoss | "slow";
  /** The relay granted in its place. */
  to?: string;
  /** Another relay has been asked for. */
  asked: boolean;
}

type Listeners = { [E in keyof PlayerEvents]: Set<(value: PlayerEvents[E]) => void> };

/**
 * Plays a broadcast on MoQ and falls back to LL-HLS when MoQ cannot play it, then tries
 * MoQ again later. With a front row, it can watch the stream's Stage room instead. See
 * README.md.
 */
export class Player {
  readonly #engines: Engines;
  readonly #stage: HTMLElement;
  readonly #relay: (ask?: RelayAsk) => Promise<RelayGrant>;
  readonly #hls: (lost?: string) => Promise<HlsAddress>;
  readonly #broadcast: string;
  /** The LL-HLS playlist, once known. Without one the player stays on MoQ. */
  #hlsUrl: string | undefined;
  #hlsRenewAt: number | undefined;
  #hlsExpiresAt: number | undefined;
  /** The CDN it is on, when the session names it. */
  #cdn: string | undefined;
  readonly #listeners: Listeners = {
    tier: new Set(),
    transport: new Set(),
    delivery: new Set(),
    relay: new Set(),
    frontRow: new Set(),
    rung: new Set(),
    rungs: new Set(),
    latency: new Set(),
    error: new Set(),
    startup: new Set(),
    rebuffer: new Set(),
  };
  readonly #latest: Partial<PlayerEvents> = {};
  #active: Slot;
  /** An engine started behind the active one, which takes over once it shows a picture. */
  #trial: Slot | undefined;
  #startTimer: ReturnType<typeof setTimeout> | undefined;
  #stallTimer: ReturnType<typeof setTimeout> | undefined;
  #trialTimer: ReturnType<typeof setTimeout> | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #frontRowTimer: ReturnType<typeof setTimeout> | undefined;
  #moveTimer: ReturnType<typeof setTimeout> | undefined;
  #move: Move | undefined;
  /** When it may ask for a faster relay again. */
  #slowAgainAt = 0;
  /** Relays lost lately, and until when to avoid each. */
  readonly #failed = new Map<string, number>();
  readonly #failedCdns = new Map<string, number>();
  readonly #frontRow: FrontRow | undefined;
  /** Whether MoQ can play here, or the player starts on LL-HLS. */
  readonly #liveFirst: boolean;
  /** Why the player is on LL-HLS, or was last. */
  #fallbackCause: TransportCause | undefined;
  #stalls: number[] = [];
  #stalled = false;
  readonly #startedAt = Date.now();
  #started = false;
  /** When the picture on screen stalled; unset while it moves. */
  #stalledAt: number | undefined;
  #retries = 0;
  #paused = false;
  #muted: boolean;
  #volume: number;
  #closed = false;

  constructor(engines: Engines, container: HTMLElement, options: PlayerOptions) {
    this.#engines = engines;
    this.#muted = options.muted ?? false;
    this.#volume = clampVolume(options.volume ?? 1);
    const { session, relayUrl, broadcast } = options;
    if (!session && !relayUrl) throw new Error("player needs relayUrl or session");
    this.#broadcast = broadcast;
    const source: (ask: RelayAsk) => Promise<RelayGrant> =
      session ?? (async () => ({ url: relayUrl as string }));
    this.#hlsUrl = options.hlsUrl;
    this.#relay = async (ask = {}) => {
      const grant = await source(ask);
      if (!options.hlsUrl && grant.hlsUrl) {
        this.#hlsUrl = grant.hlsUrl;
        this.#cdn = grant.cdn;
        const { hlsTtlMs } = grant;
        const renewIn = renewDelay(hlsTtlMs);
        this.#hlsRenewAt = renewIn && Date.now() + renewIn;
        this.#hlsExpiresAt = hlsTtlMs && Date.now() + hlsTtlMs;
      }
      return grant;
    };
    this.#hls = async (lost) => {
      if (lost) this.#failedCdns.set(lost, Date.now() + FAILED_MS);
      const due = Date.now() >= (this.#hlsRenewAt ?? Number.POSITIVE_INFINITY);
      if (!this.#hlsUrl || due || (lost && lost === this.#cdn)) {
        await this.#relay({ ...this.#ask(), hlsOnly: true }).catch((error: unknown) => {
          // The old one is better than none until it runs out.
          if (Date.now() >= (this.#hlsExpiresAt ?? 0)) throw error;
        });
      }
      if (!this.#hlsUrl) throw new Error("no LL-HLS playlist for this broadcast");
      return {
        url: this.#hlsUrl,
        renewAt: this.#hlsRenewAt,
        expiresAt: this.#hlsExpiresAt,
        ...(this.#cdn && { cdn: this.#cdn }),
      };
    };
    // A session may name a playlist; it is known once the first token arrives.
    const mayFallBack = Boolean(options.hlsUrl || session);
    this.#fallbackCause = engines.liveLacks();
    this.#liveFirst = !mayFallBack || !this.#fallbackCause;
    this.#frontRow = engines.stage && options.frontRow;

    // Engines are layered here, so one can start behind another.
    this.#stage = document.createElement("div");
    this.#stage.style.position = "relative";
    container.append(this.#stage);

    if (this.#liveFirst) {
      this.#active = this.#open("live", "start", false);
      if (mayFallBack) this.#armStartTimer();
    } else {
      this.#active = this.#open("fallback", "unsupported", false);
    }
    this.#reportTransport();
    this.#emit("tier", { tier: this.#active.engine.tier, reason: this.#active.reason });
    if (this.#frontRow) void this.#pollFrontRow();
  }

  /**
   * Listens for an event and returns a function that stops listening. A listener
   * added late is called at once with the event's latest value, if it has one.
   */
  on<E extends keyof PlayerEvents>(
    type: E,
    listener: (value: PlayerEvents[E]) => void,
  ): () => void {
    this.#listeners[type].add(listener);
    const latest = this.#latest[type];
    if (latest !== undefined) listener(latest);
    return () => this.#listeners[type].delete(listener);
  }

  get tier(): Tier {
    return this.#active.engine.tier;
  }

  /** Actual transport of the active picture, or `unknown` while a live connection settles. */
  get transport(): Transport {
    return this.#latest.transport ?? "unknown";
  }

  /** The video rendition on screen, or the one selected before the first picture. */
  get rung(): Rung | undefined {
    return this.#latest.rung;
  }

  /** The renditions offered by the active tier. */
  get rungs(): Rung[] {
    return this.#latest.rungs ?? [];
  }

  /** The last latency reading. Readings stop while paused or off screen. */
  get latency(): Latency | undefined {
    return this.#latest.latency;
  }

  /**
   * When the frame on screen was captured, as ingest placed it on the broadcast's
   * clock. Undefined before the first picture and when the broadcast has no clock.
   */
  get wallClock(): Date | undefined {
    const ms = this.#closed ? undefined : this.#active.engine.wallClock();
    return ms === undefined ? undefined : new Date(ms);
  }

  /** An active picture, excluding startup, stalls and pauses. */
  get playing(): boolean {
    return this.#started && !this.#closed && !this.#paused && this.#stalledAt === undefined;
  }

  get paused(): boolean {
    return this.#paused;
  }

  play(): void {
    this.#setPaused(false);
  }

  /** Holds the picture and silences the sound. `play` resumes at the live edge. */
  pause(): void {
    this.#setPaused(true);
  }

  get muted(): boolean {
    return this.#muted;
  }

  set muted(muted: boolean) {
    this.#muted = muted;
    if (!this.#closed) this.#active.engine.setAudio(this.#muted, this.#volume);
  }

  get volume(): number {
    return this.#volume;
  }

  /** 0 to 1; values outside are clamped. Does not change `muted`. */
  set volume(volume: number) {
    this.#volume = clampVolume(volume);
    if (!this.#closed) this.#active.engine.setAudio(this.#muted, this.#volume);
  }

  /** Pins the active tier to one rendition, or restores its automatic choice. */
  setRung(rung: Rung | undefined): void {
    if (!this.#closed) this.#active.engine.setRung(rung);
  }

  /** Changes playback speed. Live engines restore their normal hold when needed. */
  setPlaybackRate(rate: number): void {
    if (!this.#closed) this.#active.engine.setPlaybackRate(rate);
  }

  /**
   * Takes a front-row seat and watches the Stage room from it: the room plays silently
   * behind the picture on screen and takes over once it shows one. Throws when there is no
   * front row or no seat. If the room shows no picture within 10 s, the seat is given back
   * and the player stays where it was.
   */
  async joinFrontRow(): Promise<void> {
    const frontRow = this.#frontRow;
    if (!frontRow) throw new Error("this player has no front row");
    if (this.#closed || this.#onStage()) return;
    let slot: Slot | undefined;
    let lost = false;
    const seat = await frontRow.take(() => {
      lost = true;
      if (slot) this.#seatLost(slot);
    });
    if (this.#closed || lost || this.#onStage()) {
      seat.release();
      return;
    }
    clearTimeout(this.#frontRowTimer);
    this.#emit("frontRow", { available: false });
    if (this.#trial) this.#endTrial();
    slot = this.#open("stage", "seat", true, seat);
    this.#trial = slot;
    this.#trialTimer = setTimeout(() => this.#endTrial(), TRIAL_TIMEOUT_MS);
  }

  /** Whether the Stage room is on screen or starting behind it. */
  #onStage(): boolean {
    return this.tier === "stage" || this.#trial?.engine.tier === "stage";
  }

  /** Leaves the front row for MoQ, or LL-HLS where MoQ cannot play. */
  leaveFrontRow(): void {
    if (this.#closed) return;
    if (this.#trial?.engine.tier === "stage") this.#endTrial();
    else if (this.tier === "stage") this.#leaveStage();
  }

  /**
   * Keeps the picture on screen moving while the tab is hidden or the player is scrolled away,
   * for a picture-in-picture window that shows it. A change of tier ends it.
   */
  keepDrawing(keep: boolean): void {
    if (!this.#closed) this.#active.engine.keepDrawing?.(keep);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const listeners of Object.values(this.#listeners)) listeners.clear();
    for (const timer of [
      this.#startTimer,
      this.#stallTimer,
      this.#trialTimer,
      this.#retryTimer,
      this.#frontRowTimer,
      this.#moveTimer,
    ]) {
      clearTimeout(timer);
    }
    if (this.#trial) shut(this.#trial);
    shut(this.#active);
    this.#stage.remove();
  }

  #setPaused(paused: boolean): void {
    if (this.#closed || paused === this.#paused) return;
    this.#paused = paused;
    this.#active.engine.setPaused(paused);
  }

  /** Starts an engine in a layer of its own; a hidden one plays silently behind the active one. */
  #open(tier: Tier, reason: TierReason, hidden: boolean, seat?: StageSeat): Slot {
    const factory = this.#engines[tier];
    if (!factory) throw new Error(`no ${tier} engine`);
    const layer = document.createElement("div");
    if (hidden) layer.style.cssText = HIDDEN;
    this.#stage.append(layer);
    // Unset while the engine is created; what it reports in the meantime is dropped.
    let slot: Slot | undefined;
    const engine = factory(
      layer,
      {
        relay: async () => {
          const grant = await this.#relay(this.#ask(slot?.relay));
          if (slot && this.#hlsUrl && grant.moqRetryMs) {
            await this.#relaysFull(slot, grant.moqRetryMs);
            throw new Error("every relay is full");
          }
          if (slot) this.#granted(slot, grant.relay);
          return grant;
        },
        hls: this.#hls,
        broadcast: this.#broadcast,
        muted: hidden || this.#muted,
        volume: this.#volume,
        playback: (state) => slot && this.#playback(slot, state),
        lost: (cause) => slot && this.#relayLost(slot, cause),
        ...(seat && { seat }),
      },
      (type, value) => slot && this.#fromEngine(slot, type, value),
    );
    const transport = tier === "fallback" ? "ll-hls" : "unknown";
    slot = { engine, layer, reason, seat, transport, played: false };
    if (this.#paused && !hidden) slot.engine.setPaused(true);
    return slot;
  }

  #fromEngine<E extends keyof EngineEvents>(slot: Slot, type: E, value: EngineEvents[E]): void {
    if (this.#closed || (slot !== this.#trial && slot !== this.#active)) return;
    if (type === "transport") slot.transport = value as Transport;
    const fatal = type === "error" && (value as PlayerError).fatal;
    if (slot === this.#trial) {
      if (fatal) this.#endTrial();
      return;
    }
    if (fatal && slot.engine.tier === "stage") {
      this.#leaveStage();
      return;
    }
    if (fatal && slot.engine.tier === "live" && this.#hlsUrl) {
      this.#fallBack((value as PlayerError).code === "unsupported" ? "unsupported" : "error");
      return;
    }
    this.#emit(type, value as PlayerEvents[E]);
    if (type === "transport") this.#reportDelivery();
  }

  #playback(slot: Slot, state: "playing" | "stalled"): void {
    if (this.#closed) return;
    if (state === "playing") slot.played = true;
    if (slot === this.#trial) {
      if (state === "playing") this.#promote();
      return;
    }
    if (slot !== this.#active) return;
    this.#onScreen(state);
    if (state === "playing") this.#pictureBack();
    if (slot.engine.tier !== "live" || !this.#hlsUrl) return;
    clearTimeout(this.#startTimer);
    clearTimeout(this.#stallTimer);
    this.#stalled = state === "stalled";
    if (!this.#stalled) return;
    const now = Date.now();
    this.#stalls = [...this.#stalls.filter((at) => now - at < STALL_WINDOW_MS), now];
    // Another relay is being looked for, and LL-HLS comes if there is none.
    if (this.#move?.cause === "slow") return;
    if (this.#stalls.length === STALLS - 1 && this.#leaveSlow(slot)) return;
    this.#judgeStalls();
  }

  /** LL-HLS starts at the third stall, or once one has lasted 2 s. */
  #judgeStalls(): void {
    if (this.#stalls.length >= STALLS) this.#startTrial("fallback", "stalls");
    else if (this.#stalled) {
      const lasted = Date.now() - (this.#stalledAt ?? Date.now());
      this.#stallTimer = setTimeout(
        () => this.#startTrial("fallback", "stalls"),
        LONG_STALL_MS - lasted,
      );
    }
  }

  /**
   * What to tell the session: the relay and the CDN to stay on, unless they were lost, and those
   * lost lately.
   */
  #ask(relay?: string): RelayAsk {
    const failed = lately(this.#failed);
    const failedCdns = lately(this.#failedCdns);
    const cdn = this.#cdn;
    return {
      ...(relay && !failed.includes(relay) && { relay }),
      ...(failed.length > 0 && { failed }),
      ...(cdn && !failedCdns.includes(cdn) && { cdn }),
      ...(failedCdns.length > 0 && { failedCdns }),
    };
  }

  #granted(slot: Slot, relay: string | undefined): void {
    const from = slot.relay;
    slot.relay = relay;
    if (this.#closed || slot !== this.#active) return;
    // A renewal does not end the search for a faster one.
    const move = this.#move?.cause === "slow" ? undefined : this.#move;
    if (move && relay && !this.#failed.has(relay)) {
      move.to = relay;
      // The answer can take a second: controld first makes sure that the relay answers.
      if (move.asked && slot.played) this.#awaitPicture();
    }
    // There is no other: the session names a lost relay again.
    else if (move?.asked) this.#noRelay();
    else if (!move && from && relay && from !== relay) {
      this.#emit("relay", { from, to: relay, cause: "moved" });
    }
  }

  /**
   * The relay of this slot does not answer. During playback the player asks for another, and
   * keeps the last frame up meanwhile.
   */
  #relayLost(slot: Slot, cause: RelayLoss): void {
    const from = slot.relay;
    if (this.#closed || !from) return;
    this.#failed.set(from, Date.now() + FAILED_MS);
    // A retry behind LL-HLS: the next one asks for another relay.
    if (slot === this.#trial) this.#endTrial();
    // LL-HLS may be starting already, after stalls.
    if (slot !== this.#active || this.#trial) return;
    if (this.#move) {
      // The second relay is lost as well, unless this is a slow one that is being left anyway.
      if (this.#move.cause === "slow" ? this.#move.to : this.#move.asked) this.#noRelay();
      return;
    }
    clearTimeout(this.#stallTimer);
    this.#move = { from, cause, asked: false };
    // At the start there is no crowd to spread and no picture to keep, and the 1.5 s limit runs.
    const wait = slot.played ? Math.random() * SPREAD_MS : 0;
    this.#moveTimer = setTimeout(() => this.#changeRelay(slot), wait);
  }

  /**
   * The picture stutters on a relay that answers. Either the relay has more to do than it can, or
   * the viewer's link is slow. So the player tries another once, and plays on meanwhile. If the
   * picture stutters there too, LL-HLS follows as ever. False when it may not try now.
   */
  #leaveSlow(slot: Slot): boolean {
    const { relay, engine } = slot;
    if (!relay || !engine.moveTo || this.#move || this.#trial || Date.now() < this.#slowAgainAt) {
      return false;
    }
    this.#slowAgainAt = Date.now() + SLOW_AGAIN_MS;
    const move: Move = { from: relay, cause: "slow", asked: false };
    this.#move = move;
    const look = async () => {
      move.asked = true;
      const to = await this.#moveTo(slot, relay);
      if (this.#closed || this.#move !== move) return;
      if (to) {
        move.to = to;
        slot.relay = to;
        this.#awaitPicture();
        return;
      }
      this.#move = undefined;
      this.#judgeStalls();
    };
    this.#moveTimer = setTimeout(look, Math.random() * SLOW_SPREAD_MS);
    return true;
  }

  /** Moves the slot to a faster relay than `from`, if the session has one, and returns its ID. */
  async #moveTo(slot: Slot, from: string): Promise<string | undefined> {
    const grant = await this.#relay({ ...this.#ask(from), slow: true }).catch(() => undefined);
    if (!grant?.relay || grant.relay === from || grant.moqRetryMs) return;
    if (this.#closed || slot !== this.#active) return;
    return (await slot.engine.moveTo?.(grant)) ? grant.relay : undefined;
  }

  #changeRelay(slot: Slot): void {
    const move = this.#move;
    if (!move || slot !== this.#active) return;
    move.asked = true;
    if (slot.played) this.#awaitPicture();
    // A renewal may have been granted another in the meantime.
    if (!move.to) slot.engine.changeRelay?.();
  }

  /** Gives the relay that was asked for, and then the one that was granted, the time to play. */
  #awaitPicture(): void {
    clearTimeout(this.#moveTimer);
    this.#moveTimer = setTimeout(() => this.#noRelay(), MOVE_TIMEOUT_MS);
  }

  /**
   * The session sends this slot to LL-HLS. The engine is told only once it no longer matters or
   * LL-HLS has failed too, so it does not ask again at once and again.
   */
  async #relaysFull(slot: Slot, retryMs: number): Promise<void> {
    if (this.#closed) return;
    if (slot === this.#trial) this.#endTrial(retryMs);
    else if (slot === this.#active && !slot.played) this.#fallBack("full", retryMs);
    else if (slot === this.#active) {
      // It lost its relay, and there is no room on another.
      this.#endMove();
      this.#startTrial("fallback", "full");
      await new Promise((resolve) => setTimeout(resolve, TRIAL_TIMEOUT_MS));
    }
  }

  /** No other relay plays, so LL-HLS takes over, behind the last frame if there is one. */
  #noRelay(): void {
    const slow = this.#move?.cause === "slow";
    this.#endMove();
    if (!this.#hlsUrl) return;
    if (this.#active.played) this.#startTrial("fallback", slow ? "stalls" : "error");
    else this.#fallBack("error");
  }

  /** The picture moves again after a loss: on the next relay, or on the lost one after all. */
  #pictureBack(): void {
    const move = this.#move;
    if (!move) return;
    if (move.to) {
      // A link that is slow stalls on the next relay too, and then the next stall is the last.
      if (move.cause !== "slow") this.#stalls = [];
      this.#endMove(move.to);
      return;
    }
    // The slow one stutters on.
    if (move.cause === "slow") return;
    this.#move = undefined;
    clearTimeout(this.#moveTimer);
    this.#failed.delete(move.from);
  }

  /** Ends the search for another relay, on `to` or on none. */
  #endMove(to?: string): void {
    const move = this.#move;
    if (!move) return;
    this.#move = undefined;
    clearTimeout(this.#moveTimer);
    this.#emit("relay", { from: move.from, ...(to && { to }), cause: move.cause });
  }

  /** Replaces MoQ with LL-HLS at once, for MoQ that has no picture to keep on screen. */
  #fallBack(reason: TierReason, retryMs?: number): void {
    clearTimeout(this.#startTimer);
    clearTimeout(this.#stallTimer);
    clearTimeout(this.#trialTimer);
    const trial = this.#trial;
    if (trial) shut(trial);
    this.#trial = undefined;
    this.#endMove();
    this.#fallbackCause = this.#causeOf(reason);
    shut(this.#active);
    this.#active = this.#open("fallback", reason, false);
    this.#reportTransport();
    this.#emit("tier", { tier: "fallback", reason });
    if (reason !== "unsupported") this.#retryLater(retryMs);
    if (trial?.engine.tier === "stage") void this.#pollFrontRow();
  }

  /** Starts MoQ in place of the Stage room at once, as at the start of playback. */
  #leaveStage(): void {
    clearTimeout(this.#stallTimer);
    shut(this.#active);
    this.#active = this.#liveFirst
      ? this.#open("live", "left", false)
      : this.#open("fallback", "left", false);
    this.#reportTransport();
    this.#stalls = [];
    this.#stalled = false;
    this.#emit("tier", { tier: this.#active.engine.tier, reason: "left" });
    if (this.#liveFirst) this.#armStartTimer();
    void this.#pollFrontRow();
  }

  /** The seat of this slot lapsed, so it leaves the room. */
  #seatLost(slot: Slot): void {
    if (this.#closed) return;
    if (slot === this.#trial) this.#endTrial();
    else if (slot === this.#active) this.#leaveStage();
  }

  #armStartTimer(): void {
    this.#startTimer = setTimeout(() => {
      if (this.#hlsUrl) this.#fallBack("timeout");
    }, START_TIMEOUT_MS);
  }

  /** Asks now and every 5 s whether the front row has a seat free, until on stage. */
  async #pollFrontRow(): Promise<void> {
    clearTimeout(this.#frontRowTimer);
    const available = await (this.#frontRow as FrontRow).available().catch(() => false);
    if (this.#closed || this.#onStage()) return;
    if (this.#latest.frontRow?.available !== available) this.#emit("frontRow", { available });
    clearTimeout(this.#frontRowTimer);
    this.#frontRowTimer = setTimeout(() => this.#pollFrontRow(), FRONT_ROW_POLL_MS);
  }

  #startTrial(tier: "live" | "fallback", reason: TierReason): void {
    if (this.#closed || this.#trial) return;
    this.#trial = this.#open(tier, reason, true);
    this.#trialTimer = setTimeout(() => this.#endTrial(), TRIAL_TIMEOUT_MS);
  }

  /** Gives up on the trial engine, and keeps the active one. MoQ is tried again after `retryMs`. */
  #endTrial(retryMs?: number): void {
    const trial = this.#trial;
    if (!trial) return;
    this.#trial = undefined;
    clearTimeout(this.#trialTimer);
    shut(trial);
    if (trial.engine.tier === "stage") {
      void this.#pollFrontRow();
    } else if (trial.engine.tier === "live") {
      this.#retryLater(retryMs);
    } else {
      // LL-HLS did not play either. Count stalls from here.
      this.#stalls = [];
      if (this.#stalled) {
        this.#stallTimer = setTimeout(() => this.#startTrial("fallback", "stalls"), LONG_STALL_MS);
      }
    }
  }

  /** Puts the trial engine on screen in place of the active one. It started at a keyframe. */
  #promote(): void {
    const next = this.#trial as Slot;
    this.#trial = undefined;
    this.#endMove();
    clearTimeout(this.#trialTimer);
    clearTimeout(this.#stallTimer);
    if (next.engine.tier === "stage") {
      // Neither a slow MoQ start nor a retry may replace the room.
      clearTimeout(this.#startTimer);
      clearTimeout(this.#retryTimer);
    }
    next.layer.style.cssText = "";
    next.engine.setAudio(this.#muted, this.#volume);
    if (this.#paused) next.engine.setPaused(true);
    if (next.engine.tier === "fallback") this.#fallbackCause = this.#causeOf(next.reason);
    shut(this.#active);
    this.#active = next;
    this.#reportTransport();
    this.#stalls = [];
    this.#stalled = false;
    this.#emit("tier", { tier: next.engine.tier, reason: next.reason });
    this.#onScreen("playing");
    if (next.engine.tier === "fallback") this.#retryLater();
  }

  /** Reports the first picture, and how long each stall on screen lasted. */
  #onScreen(state: "playing" | "stalled"): void {
    const now = Date.now();
    if (state === "stalled") {
      if (this.#started && this.#stalledAt === undefined && !this.#paused) this.#stalledAt = now;
      return;
    }
    if (!this.#started) {
      this.#started = true;
      this.#emit("startup", { ms: now - this.#startedAt });
    } else if (this.#stalledAt !== undefined) {
      this.#emit("rebuffer", { ms: now - this.#stalledAt });
    }
    this.#stalledAt = undefined;
  }

  /**
   * Tries MoQ again behind LL-HLS: after 10 s, then twice as long each time, up to 5 min, or
   * when the session said.
   */
  #retryLater(sessionMs?: number): void {
    const delay = sessionMs ?? Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** this.#retries++);
    const retry = () => {
      if (this.#closed) return;
      if (this.#paused) this.#retryTimer = setTimeout(retry, delay);
      else this.#startTrial("live", "retry");
    };
    clearTimeout(this.#retryTimer);
    this.#retryTimer = setTimeout(retry, delay);
  }

  /** Resets the readout whenever a different engine becomes visible. */
  #reportTransport(): void {
    this.#emit("transport", this.#active.transport);
    this.#reportDelivery();
  }

  /** What the move from the active MoQ engine to LL-HLS for `reason` says about MoQ here. */
  #causeOf(reason: TierReason): TransportCause {
    if (reason === "unsupported") return "no-decoder";
    if (reason === "stalls" || reason === "full") return reason;
    // MoQ showed no picture at all. Without a session, what the dials met says why.
    const { engine, transport, played } = this.#active;
    const met = !played && transport === "unknown" ? engine.transportCause?.() : undefined;
    return met ?? (reason === "error" ? "error" : "timeout");
  }

  /** Reports the settled transport once per change; a renewal's new connection changes nothing. */
  #reportDelivery(): void {
    const { engine, transport, relay } = this.#active;
    if (transport === "unknown") {
      // The room is not a relay's transport, so what comes after it is reported again.
      if (engine.tier === "stage") delete this.#latest.delivery;
      return;
    }
    const last = this.#latest.delivery;
    let cause: TransportCause | undefined;
    if (transport === "ll-hls") cause = this.#fallbackCause;
    // The first answer stands: a renewal dials again, and says nothing new about the network.
    else if (transport === "websocket" && last?.transport === transport) cause = last.cause;
    else if (transport === "websocket") cause = engine.transportCause?.();
    if (last?.transport === transport && last.cause === cause) return;
    this.#emit("delivery", {
      transport,
      ...(cause && { cause }),
      ...(transport !== "ll-hls" && relay && { relay }),
    });
  }

  #emit<E extends keyof PlayerEvents>(type: E, value: PlayerEvents[E]): void {
    if (this.#closed) return;
    this.#latest[type] = value;
    for (const listener of this.#listeners[type]) listener(value);
  }
}

function shut(slot: Slot): void {
  slot.engine.close();
  slot.layer.remove();
  slot.seat?.release();
}

/** The IDs that are still to be avoided. Forgets the others. */
function lately(lost: Map<string, number>): string[] {
  for (const [id, until] of lost) if (until <= Date.now()) lost.delete(id);
  return [...lost.keys()];
}

function clampVolume(volume: number): number {
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
}
