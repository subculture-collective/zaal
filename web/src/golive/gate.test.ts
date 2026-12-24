import assert from "node:assert/strict";
import { test } from "node:test";
import { StreamCode } from "@moq/net";
import { PRIORITY } from "../../node_modules/@moq/hang/catalog/priority.js";
// The library does not export this. If an update packs its orders in another way, this fails.
// @ts-expect-error: it has no types under this path.
import { sendOrder } from "../../node_modules/@moq/net/priority.js";
import { Gate, isPicture } from "./gate.ts";

const order = (publisher: number, priority = 0, position = 0): number =>
  sendOrder({ publisher, priority, position });

/** What the relay is told of a picture that does not come. It does not ask for it again. */
const dropped = { code: StreamCode.Skip };

/** A connection of which `underway` bytes have not arrived, and what was written to it. */
function connection(limit: number) {
  const sent: string[] = [];
  const state = { underway: 0 };
  const gate = new Gate(() => state.underway);
  gate.limit = limit;
  const transport = {
    async createUnidirectionalStream(options: { sendOrder?: number } = {}) {
      return {
        sendOrder: options.sendOrder ?? 0,
        getWriter: () => ({
          async write(data?: Uint8Array) {
            sent.push(new TextDecoder().decode(data));
          },
        }),
      };
    },
  };
  gate.guard(transport);
  /** Opens a stream as the library does, and returns its write. */
  const open = async (sendOrder: number) => {
    const writer = (await transport.createUnidirectionalStream({ sendOrder })).getWriter();
    return (text: string) => writer.write(new TextEncoder().encode(text));
  };
  return { gate, state, sent, open };
}

test("knows the picture by its send order, whatever the viewers ask", () => {
  for (const priority of [-128, 0, 60, 127])
    for (const position of [0, 7, 2 ** 36 - 1]) {
      assert.ok(isPicture(order(PRIORITY.video, priority, position)));
      assert.ok(!isPicture(order(PRIORITY.audio, priority, position)));
      assert.ok(!isPicture(order(PRIORITY.catalog, priority, position)));
    }
  // The protocol's own streams.
  assert.ok(!isPicture(0));
});

test("the picture waits for room, and the sound does not", async () => {
  const { gate, state, sent, open } = connection(1000);
  const picture = await open(order(PRIORITY.video, 60));
  const sound = await open(order(PRIORITY.audio));
  await picture("first");
  state.underway = 1000;
  const second = picture("second");
  await sound("sound");
  assert.deepEqual(sent, ["first", "sound"]);
  gate.look();
  await sound("more");
  assert.deepEqual(sent, ["first", "sound", "more"]);
  state.underway = 999;
  gate.look();
  await second;
  assert.deepEqual(sent, ["first", "sound", "more", "second"]);
});

test("a group that still waits when the next one begins is dropped, and the new one goes", async () => {
  const { gate, state, sent, open } = connection(1000);
  const old = await open(order(PRIORITY.video));
  const next = await open(order(PRIORITY.video));
  await old("old");
  state.underway = 2000;
  const late = assert.rejects(old("late"), dropped);
  const fresh = next("fresh");
  await late;
  // Nor may it try again while there is no room.
  await assert.rejects(old("later"), dropped);
  gate.limit = 3000;
  await fresh;
  assert.deepEqual(sent, ["old", "fresh"]);
  // With room, the end of an old group still goes.
  await old("end");
  assert.deepEqual(sent, ["old", "fresh", "end"]);
});

test("nothing waits on a closed connection", async () => {
  const { gate, state, open } = connection(1000);
  const picture = await open(order(PRIORITY.video));
  state.underway = 2000;
  const waiting = assert.rejects(picture("late"), dropped);
  gate.close();
  await waiting;
});
