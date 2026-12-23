// The address of an LL-HLS playlist whose token runs out. The token is in the URL's path, so
// every file's URL carries it, and hls.js can be handed a new one between two requests: the
// picture does not notice. The same exchange takes a viewer off a CDN that stops answering. Kept
// apart from hls.ts so it can be tested without a browser.
import { retryDelay } from "./renew.ts";

/** A request that has had nothing for this long counts as failed. */
export const SILENT_MS = 3_000;
// Failures this far apart, with no answer in between, are no blip: hls.js tries again after 1 s.
const FAILING_MS = 500;
// A CDN that fails now and then is lost as well, after this many failures in this time.
const FAILURES = 3;
const FAILURES_MS = 10_000;
// All of a dead CDN's viewers find out within a second or so of each other, and each asks the
// control plane for another. They wait a random part of this first, so 10,000 of them ask at
// 5,000 a second.
const SPREAD_MS = 2_000;

/** Where a broadcast's LL-HLS playlist is, and for how long. */
export interface HlsAddress {
  url: string;
  /** When to ask for the next one, in Unix milliseconds. Unset: this one is good for ever. */
  renewAt?: number;
  /** When the URL stops working. */
  expiresAt?: number;
  /** The CDN's ID, when the session names it. Only then can the player ask for another. */
  cdn?: string;
}

/** The part of a playlist's URL that all of the broadcast's files share. */
const folder = (url: string) => url.slice(0, url.lastIndexOf("/") + 1);

/** Whether an address is a new one, not the old one back because the session did not answer. */
export const renewed = ({ renewAt = Number.POSITIVE_INFINITY }: HlsAddress) => Date.now() < renewAt;

/**
 * Whether a status is the CDN's failure: no answer at all, a refused token or a server error. A
 * file that is not there (404) is the stream's: it has ended, or the part is not out yet.
 */
export const cdnFailed = (status: number) => status === 0 || status === 403 || status >= 500;

/**
 * Keeps the addresses hls.js asks for in date, and on a CDN that answers. `ask` returns absolute
 * URLs, and is given the CDN that was lost, if one was. `restart` is called after that: hls.js
 * may have given up by then, or wait for an answer that never comes.
 */
export class HlsUrls {
  readonly #ask: (lost?: string) => Promise<HlsAddress>;
  readonly #restart: () => void;
  #current: HlsAddress;
  /** The folders of every address so far: hls.js resolves files against the one it was given. */
  readonly #folders: string[];
  #renewal: Promise<void> | undefined;
  #failures = 0;
  #retryAt = 0;
  /** When a request last got something, and when they began to fail after that. */
  #answeredAt = 0;
  #failingSince: number | undefined;
  /** When requests failed lately. */
  #failed: number[] = [];
  #leaving = false;
  /** CDNs left since a request last got something. */
  #left = 0;

  constructor(
    first: HlsAddress,
    ask: (lost?: string) => Promise<HlsAddress>,
    restart: () => void = () => {},
  ) {
    this.#current = first;
    this.#folders = [folder(first.url)];
    this.#ask = ask;
    this.#restart = restart;
  }

  /** Whether another CDN can be asked for. */
  get canLeave(): boolean {
    return this.#current.cdn !== undefined;
  }

  /** A request got something from the CDN. */
  answered(): void {
    this.#answeredAt = Date.now();
    this.#failingSince = undefined;
    this.#left = 0;
  }

  /** A request failed, or has had nothing since `at`. Leaves the CDN when that goes on. */
  failed(at = Date.now()): void {
    const { cdn } = this.#current;
    if (cdn === undefined || this.#leaving) return;
    const now = Date.now();
    if (at > this.#answeredAt) this.#failingSince ??= at;
    this.#failed = [...this.#failed.filter((then) => now - then < FAILURES_MS), now];
    const failing = this.#failingSince !== undefined && now - this.#failingSince >= FAILING_MS;
    if (failing || this.#failed.length >= FAILURES) void this.#leave(cdn);
  }

  async #leave(cdn: string): Promise<void> {
    this.#leaving = true;
    // At the start there is no crowd to spread. When the next one fails as well, back off.
    const spread = this.#answeredAt ? Math.random() * SPREAD_MS : 0;
    const wait = this.#left ? retryDelay(this.#left) : spread;
    this.#left++;
    await new Promise((resolve) => setTimeout(resolve, wait));
    // Without an answer, or with the same CDN, hls.js tries that one again.
    const next = await this.#ask(cdn).catch(() => this.#current);
    this.#use(next);
    this.#failingSince = undefined;
    this.#failed = [];
    this.#leaving = false;
    this.#restart();
  }

  #use(next: HlsAddress): void {
    this.#current = next;
    const place = folder(next.url);
    if (!this.#folders.includes(place)) this.#folders.push(place);
  }

  /**
   * The address to use now for one that hls.js asks for. Renews the token when it is due, and
   * waits for that only once the old one has run out, as after a laptop slept.
   */
  async current(url: string): Promise<string> {
    const { renewAt = Number.POSITIVE_INFINITY, expiresAt = renewAt } = this.#current;
    const now = Date.now();
    if (now >= renewAt && now >= this.#retryAt) this.#renewal ??= this.#renew();
    if (now >= expiresAt) await this.#renewal;
    const from = this.#folders.find((known) => url.startsWith(known));
    return from === undefined ? url : folder(this.#current.url) + url.slice(from.length);
  }

  async #renew(): Promise<void> {
    try {
      const next = await this.#ask();
      if (!renewed(next)) throw new Error("the same address again");
      this.#use(next);
      this.#failures = 0;
    } catch {
      // The old address still plays until it runs out; then hls.js reports what the edge says.
      this.#retryAt = Date.now() + retryDelay(++this.#failures);
    } finally {
      this.#renewal = undefined;
    }
  }
}
