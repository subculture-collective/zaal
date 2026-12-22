import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyMode,
  DEFAULT_ACTIONS,
  loadActions,
  moveAction,
  roomModes,
  saveActions,
  storageKey,
  toggleArgs,
  toggleState,
} from "./quick-actions.ts";

function memory() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

test("each account keeps its own set, and an emptied one stays empty", () => {
  const store = memory();
  assert.deepEqual(
    loadActions("alice", () => store),
    DEFAULT_ACTIONS,
  );
  saveActions("alice", ["clip", "slow"], () => store);
  saveActions("bruno", [], () => store);
  assert.deepEqual(
    loadActions("alice", () => store),
    ["clip", "slow"],
  );
  assert.deepEqual(
    loadActions("bruno", () => store),
    [],
  );
});

test("unknown, repeated and unreadable saved actions are dropped", () => {
  const store = memory();
  store.setItem(storageKey("alice"), JSON.stringify(["clip", "gone", "clip"]));
  assert.deepEqual(
    loadActions("alice", () => store),
    ["clip"],
  );
  store.setItem(storageKey("alice"), "not json");
  assert.deepEqual(
    loadActions("alice", () => store),
    DEFAULT_ACTIONS,
  );
  const blocked = () => {
    throw new Error("blocked");
  };
  assert.deepEqual(loadActions("alice", blocked), DEFAULT_ACTIONS);
  assert.doesNotThrow(() => saveActions("alice", ["clip"], blocked));
});

test("actions move one place and stop at the ends", () => {
  assert.deepEqual(moveAction(["clip", "poll", "raid"], "raid", -1), ["clip", "raid", "poll"]);
  assert.deepEqual(moveAction(["clip", "poll"], "clip", -1), ["clip", "poll"]);
  assert.deepEqual(moveAction(["clip", "poll"], "poll", 1), ["clip", "poll"]);
});

test("toggles show the room's modes and ask for the opposite", () => {
  let modes = roomModes({
    slow_seconds: 0,
    followers_only: false,
    followers_seconds: 0,
    emote_only: false,
  });
  assert.deepEqual(toggleState("slow", modes, 0), { on: false, text: "Off" });
  assert.deepEqual(toggleArgs("slow", modes, 0), { seconds: 30 });
  assert.deepEqual(toggleArgs("followers", modes, 0), { on: true, seconds: 0 });
  assert.deepEqual(toggleArgs("emoteonly", modes, 0), { on: true });

  modes = applyMode(modes, { type: "slow", slow_seconds: 120 });
  modes = applyMode(modes, { type: "followers", followers_only: true, followers_seconds: 600 });
  modes = applyMode(modes, { type: "emoteonly", emote_only: true });
  modes = applyMode(modes, { type: "raidmode", until_ms: 2000 });
  assert.equal(toggleState("slow", modes, 0).text, "On · 2 min");
  assert.equal(toggleState("followers", modes, 0).text, "On · 10 minutes");
  assert.equal(toggleState("emoteonly", modes, 0).text, "On");
  assert.deepEqual(toggleArgs("slow", modes, 0), { seconds: 0 });
  assert.deepEqual(toggleArgs("raidmode", modes, 1000), { on: false });
  // A raid whose time has passed is off, even before the server says so.
  assert.deepEqual(toggleState("raidmode", modes, 3000), { on: false, text: "Off" });
  // Raid mode ending sends no until_ms.
  assert.equal(applyMode(modes, { type: "raidmode" }).raidUntil, 0);
});
