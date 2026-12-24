import assert from "node:assert/strict";
import { test } from "node:test";
import { Arrivals } from "./arrivals.ts";

/** What the relay answers to a ping, after `before`, the bytes of other frames. */
function answer(ping: Uint8Array, before: number[] = []): ArrayBuffer {
  const message = new Uint8Array([...before, ...ping]);
  message[before.length + 7] = 0xbe;
  return message.buffer;
}

test("data has arrived once the ping behind it is answered", () => {
  const arrivals = new Arrivals();
  arrivals.handed(1000);
  const ping = arrivals.ask(0);
  arrivals.handed(500);
  assert.equal(arrivals.arrived, 0);
  assert.equal(arrivals.underway, 1500);
  assert.equal(arrivals.late(200), 200);
  arrivals.read(answer(ping));
  assert.equal(arrivals.arrived, 1000);
  assert.equal(arrivals.underway, 500);
  assert.equal(arrivals.late(200), 0);
});

test("an answer covers the pings before it, and none after it", () => {
  const arrivals = new Arrivals();
  const pings = [0, 100, 200].map((at) => {
    arrivals.handed(1000);
    return arrivals.ask(at);
  });
  arrivals.read(answer(pings[1]));
  assert.equal(arrivals.arrived, 2000);
  assert.equal(arrivals.late(1000), 800);
  // A late answer to an older one takes nothing back.
  arrivals.read(answer(pings[0]));
  assert.equal(arrivals.arrived, 2000);
});

test("finds the answer behind other frames, and leaves the session's own pings alone", () => {
  const arrivals = new Arrivals();
  arrivals.handed(1000);
  const ping = arrivals.ask(0);
  // MAX_DATA, then the answer to a keep-alive ping with the number 3.
  const others = [0x10, 0x80, 0x20, 0, 0, 0xf4, 0x8c, 0x67, 0x52, 0x9e, 0xf8, 0xc7, 0xbe, 3];
  arrivals.read(new Uint8Array(others).buffer);
  assert.equal(arrivals.arrived, 0);
  arrivals.read(answer(ping, others));
  assert.equal(arrivals.arrived, 1000);
});

test("asks once for every 32 KiB", () => {
  const arrivals = new Arrivals();
  let asked = 0;
  for (let i = 0; i < 100; i++) {
    if (!arrivals.handed(4096)) continue;
    arrivals.ask(i);
    asked++;
  }
  assert.equal(asked, 12);
});
