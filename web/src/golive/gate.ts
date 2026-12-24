// Holds the picture back while too much of the stream is on its way to the relay, so that a slow
// connection costs viewers some pictures and does not put them further behind. The catalog and the
// sound always go.
//
// The library has a limit of its own, which holds all data back alike and lets one small write
// through at a time. A frame of sound takes eight of them, and the next frame goes before it, so
// under that limit no sound arrives at all. The library also sends every picture it still has,
// however late, because the recorder asks for all of them. Here a picture that still waits when the
// next group begins is dropped: that group starts with a whole picture. No DOM here, so node:test
// covers it.

import { Errors, StreamCode } from "@moq/net";

/** Where @moq/net's priority.js puts a stream's place among those of its rank. */
const PLACES = 2 ** 36;
/** The priority @moq/publish gives the picture. The sound's is 80 and the catalog's 100. */
const PICTURE = 60;

/** Whether a stream with this send order carries the picture. */
export function isPicture(sendOrder: number): boolean {
  if (sendOrder >= 0) return false;
  const rank = Math.floor((-sendOrder - 1) / PLACES);
  return 127 - (rank % 256) === PICTURE;
}

type Writer = Pick<WritableStreamDefaultWriter<Uint8Array>, "write">;
interface SendStream {
  readonly sendOrder: number;
  getWriter(): Writer;
}
interface Transport {
  createUnidirectionalStream(options?: object): Promise<SendStream>;
}
/** Tells the relay that the rest never comes. After any other reason it asks for the group again. */
class Dropped extends Errors.Stream {
  constructor() {
    super(StreamCode.Skip, { message: "the connection had no room for this picture" });
  }
}

interface Waiting {
  go(): void;
  drop(error: Error): void;
}

export class Gate {
  /** How many bytes are on their way now. */
  readonly #underway: () => number;
  #limit = Number.POSITIVE_INFINITY;
  /** Groups of pictures, in the order they began. */
  #newest = 0;
  #waiting: Waiting[] = [];

  constructor(underway: () => number) {
    this.#underway = underway;
  }

  /** How many bytes may be on their way before the picture waits. */
  set limit(bytes: number) {
    this.#limit = bytes;
    this.look();
  }

  /** Lets what waits go, if there is room now. Call it when data has arrived. */
  look(): void {
    if (this.#full) return;
    for (const { go } of this.#waiting.splice(0)) go();
  }

  /** Holds the picture back on the streams that `transport` opens from now on. */
  guard(transport: Transport): void {
    const open = transport.createUnidirectionalStream.bind(transport);
    transport.createUnidirectionalStream = async (options) => {
      const stream = await open(options);
      const getWriter = stream.getWriter.bind(stream);
      stream.getWriter = () => this.#hold(stream, getWriter());
      return stream;
    };
  }

  /** The connection has ended, so nothing waits any more. */
  close(): void {
    this.#drop();
    this.#limit = Number.POSITIVE_INFINITY;
  }

  get #full(): boolean {
    return this.#underway() >= this.#limit;
  }

  #drop(): void {
    for (const { drop } of this.#waiting.splice(0)) drop(new Dropped());
  }

  #hold(stream: SendStream, writer: Writer): Writer {
    const write = writer.write.bind(writer);
    let group = 0;
    writer.write = (data) => {
      // Asked each time: the library may give a stream it opened for one kind to another.
      if (!isPicture(stream.sendOrder)) return write(data);
      group ||= this.#begin();
      return this.#turn(group).then(() => write(data));
    };
    return writer;
  }

  /** A new group begins, and what waits of the ones before it is too late. */
  #begin(): number {
    this.#drop();
    return ++this.#newest;
  }

  async #turn(group: number): Promise<void> {
    if (!this.#full) return;
    if (group < this.#newest) throw new Dropped();
    await new Promise<void>((go, drop) => this.#waiting.push({ go, drop }));
  }
}
