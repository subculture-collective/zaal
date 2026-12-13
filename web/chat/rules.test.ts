import assert from "node:assert/strict";
import { test } from "node:test";
import { agree, hasAgreed, parseRules, rulesChannel, type Store } from "./rules.ts";

function memory(): Store {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  };
}

test("a chat belongs to the channel of its stream", () => {
  assert.equal(rulesChannel("chat:alice.hang"), "alice");
  assert.equal(rulesChannel("chat:alice_1.hang"), "alice_1");
  assert.equal(rulesChannel("chat:test"), undefined);
  assert.equal(rulesChannel("chat:Alice.hang"), undefined);
});

test("rules come from a channel's info, and blank rules are none", () => {
  assert.deepEqual(parseRules({ rules: "Be kind.", rules_version: 3 }), {
    text: "Be kind.",
    version: 3,
  });
  assert.equal(parseRules({ rules: "", rules_version: 0 }), null);
  assert.equal(parseRules({ rules: "  \n", rules_version: 4 }), null);
  assert.equal(parseRules({ title: "an older server" }), null);
  assert.equal(parseRules(null), null);
});

test("agreeing holds for one channel and one version", () => {
  const store = memory();
  const v1 = { text: "Be kind.", version: 1 };
  assert.equal(hasAgreed(store, "alice", v1), false);
  agree(store, "alice", v1);
  assert.equal(hasAgreed(store, "alice", v1), true);
  // Another channel asks for itself; edited rules ask again.
  assert.equal(hasAgreed(store, "bob", v1), false);
  assert.equal(hasAgreed(store, "alice", { text: "Be kind. No spoilers.", version: 2 }), false);
  // Agreeing to the new version replaces the old.
  agree(store, "alice", { text: "Be kind. No spoilers.", version: 2 });
  assert.equal(hasAgreed(store, "alice", v1), false);
});

test("storage that refuses or is missing asks every time", () => {
  const refusing: Store = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  const rules = { text: "Be kind.", version: 1 };
  assert.equal(hasAgreed(refusing, "alice", rules), false);
  assert.doesNotThrow(() => agree(refusing, "alice", rules));
  assert.equal(hasAgreed(undefined, "alice", rules), false);
  assert.doesNotThrow(() => agree(undefined, "alice", rules));
});
