// The message ids a chat room remembers, to show each message once and keep deleted ones away.
// An overlay can stay open for days, so each set keeps only the newest ids. No DOM, so it runs
// under `node --test`.

/**
 * How many shown message ids a room keeps. After a reconnect, history sends the channel's 50
 * latest messages again; the ones this viewer saw are among the last it took, so 1,000 leaves
 * a wide margin.
 */
export const SEEN_KEPT = 1000;

/**
 * How many deleted message ids a room keeps. History lists up to 500 deletions, and a deletion
 * matters only while the message may still arrive: from history, held for the picture, or as a
 * reply on its way. The service refuses a reply to a message deleted earlier.
 */
export const DELETED_KEPT = 2000;

/** A set of ids that forgets the oldest past `cap`. Adding an id again makes it the newest. */
export class RecentIds extends Set<string> {
  readonly #cap: number;

  constructor(cap: number) {
    super();
    this.#cap = cap;
  }

  override add(id: string): this {
    super.delete(id);
    super.add(id);
    if (this.size > this.#cap) {
      const oldest = this.values().next();
      if (!oldest.done) super.delete(oldest.value);
    }
    return this;
  }
}
