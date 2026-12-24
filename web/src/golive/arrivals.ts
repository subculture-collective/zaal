// How much of what this page sent has reached the relay. The browser counts only the bytes it still
// holds itself. The system below it takes megabytes more before it says that a connection is slow,
// which at 1 Mbit/s is many seconds of picture. So the page puts QMux pings between its data: the
// relay reads in order, and its answer says that all data before the ping is there. No DOM here, so
// node:test covers it.

/** QX_PING of draft-ietf-quic-qmux-01, as QUIC writes these two frame types. */
const REQUEST = 0xf48c67529ef8c7bdn;
const RESPONSE = 0xf48c67529ef8c7ben;
/**
 * Our pings count from here, far above the session's own keep-alive pings, which count from 0. At
 * this size a number takes 8 bytes, of which the two highest bits say so.
 */
const FIRST = 0xc000_0000_4000_0000n;
/** One ping for this many bytes: about ten a second at the default quality. */
const EVERY = 32 * 1024;

export class Arrivals {
  #next = FIRST;
  #handed = 0;
  #asked = 0;
  #arrived = 0;
  #open: { ping: bigint; handed: number; at: number }[] = [];

  /** Notes data given to the connection. Returns whether a ping should follow it. */
  handed(bytes: number): boolean {
    this.#handed += bytes;
    return this.#handed - this.#asked >= EVERY;
  }

  /** The message that asks whether everything handed over so far has arrived. */
  ask(at: number): Uint8Array<ArrayBuffer> {
    this.#asked = this.#handed;
    this.#open.push({ ping: this.#next, handed: this.#handed, at });
    const message = new DataView(new ArrayBuffer(16));
    message.setBigUint64(0, REQUEST);
    message.setBigUint64(8, this.#next++);
    return new Uint8Array(message.buffer);
  }

  /** Looks for an answer in a message from the relay, which may hold other frames before it. */
  read(message: ArrayBuffer): void {
    const view = new DataView(message);
    for (let i = 0; i + 16 <= view.byteLength; i++) {
      if (view.getUint8(i) !== 0xf4 || view.getBigUint64(i) !== RESPONSE) continue;
      const ping = view.getBigUint64(i + 8);
      // The relay answers the newest ping it has read, for all before it.
      const answered = this.#open.findLast((asked) => asked.ping <= ping);
      if (!answered) continue;
      this.#arrived = answered.handed;
      this.#open = this.#open.filter((asked) => asked.ping > ping);
    }
  }

  /** The bytes that are not known to have reached the relay. */
  get underway(): number {
    return this.#handed - this.#arrived;
  }

  /** The bytes that have reached the relay. */
  get arrived(): number {
    return this.#arrived;
  }

  /** For how many milliseconds the oldest data without an answer has been on its way. */
  late(at: number): number {
    return this.#open.length > 0 ? at - this.#open[0].at : 0;
  }
}
