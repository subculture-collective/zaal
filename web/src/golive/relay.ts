// The publisher's connection to the relay: one WebSocket that knows what has arrived, and a token
// that can be renewed on it.
//
// @moq/net can dial by itself, but it hides the socket, and then nothing on the page can tell a slow
// connection from a fast one. It also asks for "moq-lite-07", the version that takes a new token on
// an open connection, while the relay we build still calls that version "moq-lite-07-wip". A relay
// that does not offer it falls back to moq-lite-06, where a new token takes a new connection.

import * as Moq from "@moq/net";
import * as Qmux from "@moq/qmux";
import { Arrivals } from "./arrivals.ts";
import { Gate } from "./gate.ts";

// QMux 02 would close the connection over a ping that the session itself did not number, and 00 has
// no pings.
const MUX = "qmux-01";
const VERSIONS = ["moq-lite-07-wip", "moq-lite-06"];
const DIAL_MS = 10_000;
/** Data this long on its way waits in a queue. A round trip to the relay is shorter. */
const LATE_MS = 1_000;
/** How much of the stream may be on its way before the picture waits. More than LATE_MS. */
const UNDERWAY_MS = 2_000;
/** The library's own limit on data on its way, out of reach: gate.ts says why. */
const NO_LIMIT = 2 ** 30;

export class Relay {
  readonly #socket: WebSocket;
  readonly #auth = new Moq.Auth.Handle();
  #session: Moq.Connection.Session | undefined;
  #credential: Moq.Auth.Credential | undefined;
  readonly #arrivals = new Arrivals();
  readonly #gate = new Gate(() => this.#arrivals.underway);
  readonly #send: WebSocket["send"];
  /** Called after each message. */
  onsend: (() => void) | undefined;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    this.#send = socket.send.bind(socket);
    socket.send = (data: Uint8Array<ArrayBuffer>) => {
      this.#send(data);
      if (this.#arrivals.handed(data.byteLength) && this.#session) this.#ask();
      this.onsend?.();
    };
    socket.addEventListener("message", ({ data }) => {
      this.#arrivals.read(data);
      this.#gate.look();
    });
    socket.addEventListener("close", () => this.#gate.close());
  }

  /** Connects and offers what `origin` holds. Rejects when the relay cannot be reached or refuses. */
  static async dial(url: string, token: string, origin: Moq.Origin.Consumer): Promise<Relay> {
    const address = new URL(url);
    address.searchParams.set("jwt", token);
    const dialed = new URL(address);
    dialed.protocol = address.protocol === "http:" ? "ws:" : "wss:";
    const socket = new WebSocket(
      dialed,
      VERSIONS.map((version) => `${MUX}.${version}`),
    );
    const relay = new Relay(socket);
    try {
      await opened(socket);
      const transport = new Qmux.Session(socket as ConstructorParameters<typeof Qmux.Session>[0], {
        // The windows @moq/net gives its own WebSocket sessions.
        config: { maxStreams: 10_000, receiveWindow: 4 << 20, streamReceiveWindow: 4 << 20 },
      });
      transport.setSendBufferSize(NO_LIMIT);
      relay.#gate.guard(transport);
      await transport.ready;
      const version = transport.protocol.replace(/-wip$/, "");
      Object.defineProperty(transport, "protocol", { value: version });
      relay.#session = await Moq.Connection.connect({
        url: address,
        transport: transport as unknown as WebTransport,
        publish: origin,
        auth: relay.#auth,
        timeout: Moq.Clock.Duration.millis(DIAL_MS),
      });
      return relay;
    } catch (error) {
      relay.close();
      throw error;
    }
  }

  /** Resolves when the connection ends, from either side. */
  async closed(): Promise<void> {
    await this.#session?.closed;
  }

  /**
   * Presents a new token on the open connection. False when the relay takes none there, so that the
   * connection ends with the token it began with.
   */
  async renew(token: string): Promise<boolean> {
    const next = this.#auth.add(token);
    try {
      await next.answered;
    } catch {
      next.close();
      return false;
    }
    // Only now: a relay that is left with no valid token for a moment ends the stream.
    this.#credential?.close();
    this.#credential = next;
    return true;
  }

  /** The bytes that have reached the relay, and whether the ones after them wait in a queue. */
  measure(): { arrived: number; waiting: boolean } {
    const waiting = this.#arrivals.late(performance.now()) > LATE_MS;
    this.#ask();
    return { arrived: this.#arrivals.arrived, waiting };
  }

  /** Says how much can arrive, in kbit/s, and so how much may be on its way. */
  pace(kbps: number): void {
    this.#gate.limit = (kbps / 8) * UNDERWAY_MS;
  }

  #ask(): void {
    this.#send(this.#arrivals.ask(performance.now()));
  }

  close(): void {
    this.#session?.abort();
    this.#socket.close();
  }
}

function opened(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error("The relay did not answer.")), DIAL_MS);
    const failed = () => reject(new Error("The relay did not take the connection."));
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("close", failed, { once: true });
    socket.addEventListener("open", () => clearTimeout(late), { once: true });
    socket.addEventListener("close", () => clearTimeout(late), { once: true });
  });
}
