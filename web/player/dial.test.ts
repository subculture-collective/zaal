import assert from "node:assert/strict";
import { test } from "node:test";
import { dialCause, watchDials } from "./dial.ts";

/** A WebTransport whose handshake the test decides. */
class Native {
  static made: Native[] = [];
  readonly url: string;
  readonly closed = Promise.resolve();
  readonly ready: Promise<void>;
  settle!: { resolve: () => void; reject: (error: Error) => void };
  constructor(url: string | URL) {
    this.url = String(url);
    this.ready = new Promise((resolve, reject) => {
      this.settle = { resolve, reject };
    });
    Native.made.push(this);
  }
  close() {
    this.settle.reject(new Error("closed"));
  }
}

const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

test("tells a WebTransport dial that failed from one cut short", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const scope = { WebTransport: Native as unknown as typeof WebTransport };
  watchDials(scope);
  const wrapped = scope.WebTransport;
  watchDials(scope);
  assert.equal(scope.WebTransport, wrapped, "wrapped once");

  const dial = (url: string) => {
    const transport = new scope.WebTransport(url);
    transport.ready.catch(() => {});
    return { transport, native: Native.made.at(-1) as Native };
  };
  const relay = "https://relay.example/?jwt=a";
  assert.equal(dialCause(relay, Date.now()), "timeout", "never dialed");

  // The network rejects UDP, so the browser reports a failure at once.
  dial(relay).native.settle.reject(new Error("Opening handshake failed."));
  await settled();
  assert.equal(dialCause("https://relay.example/?jwt=b", Date.now()), "refused");
  assert.equal(dialCause("https://other.example/", Date.now()), "timeout");
  assert.equal(dialCause(relay, Date.now() + 1), "timeout", "an earlier dial does not count");

  // The network drops UDP: WebSocket wins and the library closes the dial.
  t.mock.timers.tick(1_000);
  let since = Date.now();
  dial(relay).transport.close();
  await settled();
  assert.equal(dialCause(relay, since), "timeout");

  // Or the browser itself gives the silent handshake up.
  t.mock.timers.tick(1_000);
  since = Date.now();
  const silent = dial(relay);
  t.mock.timers.tick(5_000);
  silent.native.settle.reject(new Error("Opening handshake failed."));
  await settled();
  assert.equal(dialCause(relay, since), "timeout");
});

test("leaves a browser without WebTransport alone", () => {
  const scope: { WebTransport?: typeof WebTransport } = {};
  watchDials(scope);
  assert.deepEqual(scope, {});
});
