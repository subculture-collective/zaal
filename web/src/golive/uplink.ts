// Whether the streamer's connection carries what the encoder makes, and which quality to send
// instead when it does not. The relay library lowers nothing over WebSocket, and a bitrate cap
// alone does not hold a busy picture, so this goes by the bytes that reached the relay (arrivals.ts
// counts them). Fed once a second; no DOM here, so node:test covers it.

import { AUDIO_KBPS, type Quality, steps } from "./quality.ts";

/** What happened in one second, as kilobits. */
export interface Second {
  /** What the encoders made. */
  encoded: number;
  /** What reached the relay. */
  arrived: number;
  /** Data has been on its way for longer than a round trip takes: the connection is the limit. */
  waiting: boolean;
  /** The share of the captured frames the encoder had no time for, from 0 to 1. */
  skipped: number;
}

/** Why the picture is below the pick. */
export type Reason = "connection" | "computer" | "picture";

/** This many seconds in a row decide a step down. A keyframe or a hiccup is shorter. */
const WINDOW = 4;
/** A new step gets this long before it is judged: what was waiting has to leave first. */
const SETTLE = 8;
/** The connection must keep up this long before the picture goes up a step again. */
const RAISE_AFTER = 60;
const RAISE_MOST = 600;
/** A step up that comes down again this soon was too much, so the next try waits longer. */
const FAILED_RAISE = 30;
/** What a step may ask of the measured connection, which other traffic shares. */
const SHARE = 0.8;
/** How far above the pick a busy picture may go before the size comes down. */
const OVERSHOOT = 1.5;
/** Nothing at all arriving for this many seconds is a lost connection, not a slow one. */
const DEAD = 8;

export class Uplink {
  readonly #steps: Quality[];
  #at = 0;
  #reason: Reason | undefined;
  #recent: Second[] = [];
  #settle = 0;
  #clear = 0;
  #silent = 0;
  #raiseAfter = RAISE_AFTER;
  #sinceRaise = Number.POSITIVE_INFINITY;
  #stuck = false;

  constructor(pick: Quality) {
    this.#steps = steps(pick);
  }

  /** The quality to send now. */
  get quality(): Quality {
    return this.#steps[this.#at];
  }

  /** Why the quality is below the pick, or undefined while it is the pick. */
  get reason(): Reason | undefined {
    return this.#at > 0 ? this.#reason : undefined;
  }

  /** The connection does not carry even the lowest step, so viewers see the picture stall. */
  get stuck(): boolean {
    return this.#stuck;
  }

  /** The connection takes nothing any more, although data waits. */
  get dead(): boolean {
    return this.#silent >= DEAD;
  }

  /** Takes one second's figures. Read `quality` afterwards. */
  note(second: Second): void {
    this.#silent = second.waiting && second.arrived <= 0 ? this.#silent + 1 : 0;
    this.#clear = second.waiting ? 0 : this.#clear + 1;
    this.#sinceRaise += 1;
    if (this.#clear >= WINDOW) this.#stuck = false;
    if (this.#settle > 0) {
      this.#settle -= 1;
      return;
    }
    this.#recent.push(second);
    if (this.#recent.length < WINDOW) return;
    if (this.#recent.length > WINDOW) this.#recent.shift();
    // A connection that takes nothing is the caller's to replace, and says nothing about its speed.
    if (this.#silent > 0) return;

    const encoded = mean(this.#recent.map((s) => s.encoded));
    const arrived = mean(this.#recent.map((s) => s.arrived));
    // A busy picture makes the encoder go over its cap, and the lower steps will go over too.
    const over = Math.max(1, (encoded - AUDIO_KBPS) / this.quality.kbps);
    const fits = (limit: number) => (step: Quality) => step.kbps * over + AUDIO_KBPS <= limit;

    // Data that waits is only a problem while more keeps coming than arrives. When less comes, the
    // queue gets shorter and the step already helps.
    if (this.#recent.every((s) => s.waiting) && encoded >= arrived * 0.95) {
      this.#lower("connection", fits(arrived * SHARE));
    } else if (mean(this.#recent.map((s) => s.skipped)) > 0.25) {
      this.#lower("computer", () => true);
    } else if (!second.waiting && encoded > this.#steps[0].kbps * OVERSHOOT + AUDIO_KBPS) {
      this.#lower("picture", fits(this.#steps[0].kbps * OVERSHOOT + AUDIO_KBPS));
    } else if (
      this.#at > 0 &&
      this.#clear >= this.#raiseAfter &&
      fits(this.#steps[0].kbps * OVERSHOOT + AUDIO_KBPS)(this.#steps[this.#at - 1])
    ) {
      this.#at -= 1;
      this.#sinceRaise = 0;
      this.#change();
    }
  }

  /** The encoder failed at this quality. Returns whether there is a lower one to try. */
  failed(): boolean {
    if (this.#at === this.#steps.length - 1) return false;
    this.#lower("computer", () => true);
    return true;
  }

  /** A new connection carries nothing over from the old one but the quality in use. */
  reconnected(): void {
    this.#silent = 0;
    this.#change();
  }

  #lower(reason: Reason, fits: (step: Quality) => boolean): void {
    const last = this.#steps.length - 1;
    if (this.#at === last) {
      this.#stuck = reason === "connection";
      return;
    }
    if (this.#sinceRaise < FAILED_RAISE)
      this.#raiseAfter = Math.min(RAISE_MOST, this.#raiseAfter * 2);
    const next = this.#steps.findIndex((step, i) => i > this.#at && fits(step));
    this.#at = next < 0 ? last : next;
    this.#reason = reason;
    this.#change();
  }

  #change(): void {
    this.#recent = [];
    this.#settle = SETTLE;
    this.#clear = 0;
  }
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
