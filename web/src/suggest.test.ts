import assert from "node:assert/strict";
import { test } from "node:test";
import type { SearchResults } from "./search.ts";
import {
  addRecent,
  clearRecent,
  loadRecent,
  moveActive,
  recentSuggestions,
  suggestionName,
  suggestions,
} from "./suggest.ts";

function memory(initial?: string) {
  const data = new Map<string, string>(initial ? [["zaal.recent-searches", initial]] : []);
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const results: SearchResults = {
  query: "al",
  suggestions: [],
  channels: [
    { name: "alice", broadcast: "alice.hang", live: true, viewers: 2 },
    { name: "alan", broadcast: "alan.hang", live: false, viewers: 0 },
  ],
  live: [{ name: "alice", broadcast: "alice.hang", viewers: 2 }],
  categories: [{ name: "Jazz", slug: "jazz" }],
  clips: [],
};

test("suggestions are channels then categories, each with its kind, and a search row last", () => {
  const list = suggestions(results, "al");
  assert.deepEqual(
    list.map((s) => [s.kind, s.label, s.href, s.live?.viewers]),
    [
      ["channel", "alice", "/channel.html?name=alice", 2],
      ["channel", "alan", "/channel.html?name=alan", undefined],
      ["category", "Jazz", "/category.html?name=jazz", undefined],
      ["search", "Search for al", "/search.html?q=al", undefined],
    ],
  );
});

test("a channel suggestion carries its avatar, empty when the server sends none", () => {
  const withAvatar = {
    ...results,
    channels: [
      {
        name: "alice",
        broadcast: "alice.hang",
        live: true,
        viewers: 2,
        avatar_url: "/api/avatars/alice/0123456789abcdef.jpg",
      },
      { name: "alan", broadcast: "alan.hang", live: false, viewers: 0 },
    ],
  };
  const channels = suggestions(withAvatar, "al").filter((s) => s.kind === "channel");
  assert.deepEqual(
    channels.map((s) => s.avatar_url),
    ["/api/avatars/alice/0123456789abcdef.jpg", ""],
  );
});

test("the search row is there when nothing matches, and not for a blank term", () => {
  const nothing = { ...results, channels: [], categories: [] };
  assert.deepEqual(
    suggestions(nothing, " zz ").map((s) => [s.kind, s.href]),
    [["search", "/search.html?q=zz"]],
  );
  assert.deepEqual(suggestions(nothing, "  "), []);
});

test("at most five matches, then the search row", () => {
  const channels = Array.from({ length: 9 }, (_, i) => ({
    name: `c${i}`,
    broadcast: `c${i}.hang`,
    live: false,
    viewers: 0,
  }));
  const list = suggestions({ ...results, channels }, "c");
  assert.equal(list.length, 6);
  assert.equal(list[5]?.kind, "search");
});

test("an option's name says its kind, and viewers for a live channel", () => {
  const names = [...suggestions(results, "al"), ...recentSuggestions(["jazz"])].map(suggestionName);
  assert.deepEqual(names, [
    "alice, Channel, live, 2 viewers",
    "alan, Channel",
    "Jazz, Category",
    "Search for al",
    "jazz, Recent search",
  ]);
});

test("recent searches keep the newest first, once each, five at most", () => {
  const store = memory();
  for (const t of ["a1", "b2", "c3", "d4", "e5", "f6"]) addRecent(store, t);
  addRecent(store, "  D4 ");
  addRecent(store, "   ");
  assert.deepEqual(loadRecent(store), ["D4", "f6", "e5", "c3", "b2"]);
  clearRecent(store);
  assert.deepEqual(loadRecent(store), []);
});

test("unreadable stored recents are none", () => {
  assert.deepEqual(loadRecent(memory("not json")), []);
  assert.deepEqual(loadRecent(memory('{"a":1}')), []);
  assert.deepEqual(loadRecent(memory('["x",3]')), ["x"]);
});

test("arrow keys wrap through the options", () => {
  assert.equal(moveActive(-1, 3, "ArrowDown"), 0);
  assert.equal(moveActive(2, 3, "ArrowDown"), 0);
  assert.equal(moveActive(-1, 3, "ArrowUp"), 2);
  assert.equal(moveActive(0, 3, "ArrowUp"), 2);
  assert.equal(moveActive(0, 0, "ArrowDown"), -1);
});
