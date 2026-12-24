// The right to publish: the relay token controld gives a streamer for their own channel
// (control/golive). It lasts minutes, so the page renews it while it is live. This decides when to
// ask again and when a refusal ends the stream. No DOM here, so node:test covers it.

import { renewDelay, retryDelay } from "../../player/renew.ts";
import { ApiError, api } from "../account-api.ts";

const PATH = "/api/channel/publish";

export interface Grant {
  broadcast: string;
  session: string;
  relay_url: string;
  token: string;
  /** Seconds, so that a wrong clock does not matter. */
  expires_in: number;
  server_time: string;
}

type Ask = (method: string, path: string, body: unknown) => Promise<Grant>;

/** Someone publishes this channel already, and `takeOver` was not set. */
export const isLiveAlready = (error: unknown) => error instanceof ApiError && error.status === 409;

export class Permit {
  readonly broadcast: string;
  readonly relayUrl: string;
  /** How far this computer's clock is ahead of the server's, in ms. */
  readonly clockAhead: number;
  /** Why the server ended the stream. The stream has at most a token's lifetime left then. */
  refused: string | undefined;
  readonly #ask: Ask;
  readonly #session: string;
  #token: string;
  #next: number;
  #expires: number;
  #failures = 0;
  #asking: Promise<boolean> | undefined;

  private constructor(ask: Ask, grant: Grant, now: number, clockAhead: number) {
    this.#ask = ask;
    this.broadcast = grant.broadcast;
    this.relayUrl = grant.relay_url;
    this.clockAhead = clockAhead;
    this.#session = grant.session;
    this.#token = grant.token;
    [this.#next, this.#expires] = times(grant, now);
  }

  /** Asks to go live. `takeOver` replaces a stream that is live already. */
  static async request(takeOver: boolean, ask: Ask = api): Promise<Permit> {
    const asked = Date.now();
    const grant = await ask("POST", PATH, { take_over: takeOver });
    const answered = Date.now();
    const ahead = (asked + answered) / 2 - Date.parse(grant.server_time);
    return new Permit(ask, grant, performance.now(), ahead);
  }

  get token(): string {
    return this.#token;
  }

  /** Renews the token once that is due. True when there is a new one. */
  async keep(now = performance.now()): Promise<boolean> {
    return now >= this.#next ? this.#renew(now) : false;
  }

  /** A token for a new connection: the one at hand, or a new one when it may have run out. */
  async fresh(now = performance.now()): Promise<string> {
    // A computer that slept may not have counted the time, so a failed dial calls expire().
    if (now >= this.#expires && !(await this.#renew(now)) && !this.refused)
      throw new Error("The server gave no new token.");
    return this.#token;
  }

  /** The relay did not take the token at hand, so the next dial asks for a new one. */
  expire(): void {
    this.#expires = 0;
  }

  /** Ends the stream's right to publish, also when the page is being closed. */
  end(): void {
    void fetch(PATH, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session: this.#session }),
      keepalive: true,
    }).catch(() => {});
  }

  #renew(now: number): Promise<boolean> {
    this.#asking ??= this.#request(now).finally(() => {
      this.#asking = undefined;
    });
    return this.#asking;
  }

  async #request(now: number): Promise<boolean> {
    if (this.refused) return false;
    try {
      const grant = await this.#ask("POST", PATH, { session: this.#session });
      // A new account name is a new channel, and this stream stays under the old one.
      if (grant.broadcast !== this.broadcast) {
        this.refused = "Your channel's name changed. Go live again to stream under the new name.";
        return false;
      }
      this.#failures = 0;
      this.#token = grant.token;
      [this.#next, this.#expires] = times(grant, now);
      return true;
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 410].includes(error.status ?? 0))
        this.refused =
          error.status === 401
            ? "You signed out, so your stream ended. Sign in, then go live again."
            : error.message;
      this.#failures += 1;
      this.#next = now + retryDelay(this.#failures);
      return false;
    }
  }
}

/** When to renew a token, and when it is too old to connect with. */
function times({ expires_in }: Grant, now: number): [next: number, expires: number] {
  const ttl = expires_in * 1000;
  return [now + (renewDelay(ttl) ?? ttl), now + ttl * 0.9];
}
