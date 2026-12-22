import assert from "node:assert/strict";
import test from "node:test";
import { bitrate, duration, hiddenTiles, saveHiddenTiles } from "./live-stats.ts";

test("session time reads as hours, minutes and seconds", () => {
  assert.equal(duration(0), "0:00:00");
  assert.equal(duration(3723.9), "1:02:03");
  assert.equal(duration(36 * 3600), "36:00:00");
  assert.equal(duration(-5), "0:00:00");
});

test("a bitrate reads with its state", () => {
  assert.deepEqual(bitrate({ state: "healthy", kbps: 4512 }), {
    value: "4.5 Mbps",
    note: "Healthy",
  });
  assert.deepEqual(bitrate({ state: "low", kbps: 800 }), { value: "800 kbps", note: "Low" });
  assert.equal(bitrate({ state: "none", kbps: 0 }).value, "None");
  assert.equal(bitrate({ state: "unmeasured", kbps: 0 }).note, "Not measured over WHIP");
  assert.equal(bitrate({ state: "unknown", kbps: 0 }).note, "Not available");
});

test("hidden tiles are kept for each user", () => {
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
  saveHiddenTiles("alice", ["viewers", "bitrate"], storage);
  assert.deepEqual(hiddenTiles("alice", storage), ["viewers", "bitrate"]);
  assert.deepEqual(hiddenTiles("bob", storage), []);
  items.set("zaal-desk-hidden-stats:bob", '["gone","time"]');
  assert.deepEqual(hiddenTiles("bob", storage), ["time"]);
  for (const bad of ["{", "3", "null"]) {
    items.set("zaal-desk-hidden-stats:bob", bad);
    assert.deepEqual(hiddenTiles("bob", storage), []);
  }
});
