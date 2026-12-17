import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { subscribeDirectory } from "./directory-poll.ts";

test("one poll serves concurrent and late subscribers until the last leaves", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const responses = [
    Response.json({ channels: [{ name: "live" }] }),
    new Response(null, { status: 503 }),
    Response.json({ channels: [] }),
  ];
  const request = t.mock.method(globalThis, "fetch", async () => responses.shift());
  const first = t.mock.fn();
  const second = t.mock.fn();
  const leave = subscribeDirectory(first);
  const stop = subscribeDirectory(second);
  await setImmediate();
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(first.mock.calls[0].arguments, [[{ name: "live" }]]);
  const late = t.mock.fn();
  const detach = subscribeDirectory(late);
  assert.deepEqual(late.mock.calls[0].arguments, first.mock.calls[0].arguments);
  leave();
  t.mock.timers.tick(9999);
  assert.equal(request.mock.callCount(), 1);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(second.mock.calls[1].arguments, [null]);
  t.mock.timers.tick(10000);
  await setImmediate();
  assert.deepEqual(late.mock.calls[2].arguments, [[]]);
  assert.equal(first.mock.callCount(), 1);
  stop();
  detach();
  t.mock.timers.tick(10000);
  assert.equal(request.mock.callCount(), 3);
});

test("a stopped request cannot publish into a new subscription", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ channels: [] }));
  const listener = t.mock.fn();
  subscribeDirectory(listener)();
  assert.equal(request.mock.calls[0].arguments[1]?.signal?.aborted, true);
  const stop = subscribeDirectory(listener);
  await setImmediate();
  assert.equal(listener.mock.callCount(), 1);
  t.mock.timers.tick(10000);
  assert.equal(request.mock.callCount(), 3);
  stop();
});
