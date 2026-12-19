import assert from "node:assert/strict";
import test from "node:test";
import { positions, savePosition } from "./progress.ts";

test("unfinished recordings are bounded, per viewer and removable", () => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      setItem: (key: string, value: string) => data.set(key, value),
      getItem: (key: string) => data.get(key),
      removeItem: (key: string) => data.delete(key),
    },
  });
  for (let i = 1; i <= 7; i++) {
    savePosition("eve", { broadcast: "alice.hang", id: String(i), seconds: 10 });
  }
  assert.deepEqual(
    positions("eve").map((row) => row.id),
    ["7", "6", "5", "4", "3", "2"],
  );
  assert.deepEqual(positions("bob"), []);
  const replay = { broadcast: "alice.hang", id: "5", seconds: 21 };
  savePosition("eve", replay);
  assert.deepEqual(positions("eve")[0], replay);
  savePosition("eve", { ...replay, seconds: 0 });
  assert.equal(positions("eve").length, 5);
  savePosition("eve");
  assert.deepEqual(positions("eve"), []);
  data.set("zaal.resume.eve", "bad data");
  assert.deepEqual(positions("eve"), []);
});
