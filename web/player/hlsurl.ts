// The address of an LL-HLS playlist whose token runs out. The token is in the URL's path, so
// every file's URL carries it, and hls.js can be handed a new one between two requests: the
// picture does not notice. Kept apart from hls.ts so it can be tested without a browser.
import { retryDelay } from "./renew.ts";

/** Where a broadcast's LL-HLS playlist is, and for how long. */
export interface HlsAddress {
  url: string;
  /** When to ask for the next one, in Unix milliseconds. Unset: this one is good for ever. */
  renewAt?: number;
  /** When the URL stops working. */
  expiresAt?: number;
}

/** The part of a playlist's URL that all of the broadcast's files share. */
const folder = (url: string) => url.slice(0, url.lastIndexOf("/") + 1);

/** Whether an address is a new one, not the old one back because the session did not answer. */
export const renewed = ({ renewAt = Number.POSITIVE_INFINITY }: HlsAddress) => Date.now() < renewAt;

/** Keeps the addresses hls.js asks for in date. `ask` returns absolute URLs. */
export class HlsUrls {
  readonly #ask: () => Promise<HlsAddress>;
  #current: HlsAddress;
  /** The folders of every address so far: hls.js resolves files against the one it was given. */
  readonly #folders: string[];
  #renewal: Promise<void> | undefined;
  #failures = 0;
  #retryAt = 0;

  constructor(first: HlsAddress, ask: () => Promise<HlsAddress>) {
    this.#current = first;
    this.#folders = [folder(first.url)];
    this.#ask = ask;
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
      this.#current = next;
      this.#failures = 0;
      const place = folder(next.url);
      if (!this.#folders.includes(place)) this.#folders.push(place);
    } catch {
      // The old address still plays until it runs out; then hls.js reports what the edge says.
      this.#retryAt = Date.now() + retryDelay(++this.#failures);
    } finally {
      this.#renewal = undefined;
    }
  }
}
