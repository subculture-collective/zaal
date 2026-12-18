import assert from "node:assert/strict";
import { test } from "node:test";
import { watchPoints } from "./player-points.ts";

test("paused, hidden and suspended time never counts as played", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
  });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url.split("=")[1] ?? "");
    return new Response();
  });
  const player = { playing: false };
  const stop = watchPoints("a.hang", player);
  function tick(ms = 1000) {
    now += ms;
    t.mock.timers.tick(1000);
  }
  tick();
  player.playing = true;
  tick();
  tick(30000);
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  tick(30000);
  doc.visibilityState = "visible";
  tick();
  player.playing = false;
  tick(30000);
  player.playing = true;
  tick();
  tick(70000);
  stop();
  tick(30000);
  assert.deepEqual(calls, ["0", "30000", "0", "0", "0"]);
});
