import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bareTerm,
  categoryNote,
  firstHit,
  hits,
  isEmpty,
  leadChannel,
  parseSearchQuery,
  relatedSearches,
  type SearchResults,
  searchPage,
} from "./search.ts";

const none: SearchResults = {
  query: "zz",
  suggestions: [],
  channels: [],
  live: [],
  categories: [],
  clips: [],
};

test("the query is read back, and an unknown tab is All", () => {
  assert.deepEqual(parseSearchQuery("?q=jazz+%26+more&tab=clips"), {
    term: "jazz & more",
    tab: "clips",
  });
  assert.deepEqual(parseSearchQuery("?q=a&tab=nope"), { term: "a", tab: "all" });
  assert.deepEqual(parseSearchQuery(""), { term: "", tab: "all" });
});

test("the page address keeps the tab, and All needs none", () => {
  assert.equal(searchPage("a b"), "/search.html?q=a+b");
  assert.equal(searchPage("a", "live"), "/search.html?q=a&tab=live");
});

test("hits link to the channel, the player and the clip", () => {
  const results: SearchResults = {
    ...none,
    channels: [
      {
        name: "Alice",
        broadcast: "alice.hang",
        live: true,
        viewers: 1,
        avatar_url: "/api/avatars/alice/0123456789abcdef.jpg",
      },
    ],
    live: [{ name: "Alice", broadcast: "alice.hang", viewers: 2 }],
    categories: [
      { name: "Chess", slug: "chess", channels: 2, viewers: 5 },
      { name: "Go", slug: "go", channels: 0, viewers: 0 },
    ],
    clips: [
      {
        id: "c1",
        broadcast: "alice.hang",
        by: "dave",
        duration_ms: 65000,
        created_at: "2026-01-01T00:00:00Z",
        views: 5,
        page: "/clip.html?id=c1",
      },
    ],
  };
  const groups = hits(results);
  assert.equal(groups.channels[0]?.href, "/channel.html?name=alice");
  assert.equal(groups.channels[0]?.note, "live, 1 viewer");
  assert.deepEqual(groups.channels[0]?.face, {
    name: "Alice",
    url: "/api/avatars/alice/0123456789abcdef.jpg",
  });
  assert.deepEqual(groups.live[0]?.face, { name: "Alice", url: "" });
  assert.equal(groups.live[0]?.href, "/?broadcast=alice.hang");
  assert.equal(groups.live[0]?.note, "2 viewers");
  assert.equal(groups.clips[0]?.note, "1:05");
  assert.equal(groups.categories[0]?.href, "/category.html?name=chess");
  assert.equal(groups.categories[0]?.note, "2 live channels, 5 viewers");
  assert.equal(groups.categories[1]?.note, "No live channels");
  assert.equal(firstHit(results)?.href, "/channel.html?name=alice");
  assert.equal(firstHit(none), undefined);
});

test("suggestions alone are not results", () => {
  assert.equal(isEmpty({ ...none, suggestions: ["alice"] }), true);
  assert.equal(isEmpty({ ...none, categories: [{ name: "Music", slug: "music" }] }), false);
});

test("related searches skip the term and repeats, and stop at five", () => {
  assert.deepEqual(relatedSearches("alicx", ["Alice"], ["bob", "alice", "Carol"]), [
    "Alice",
    "alic",
    "bob",
    "Carol",
  ]);
  assert.deepEqual(relatedSearches("zz", [], ["a", "b", "c", "d", "e", "f"]), [
    "a",
    "b",
    "c",
    "d",
    "e",
  ]);
  assert.deepEqual(relatedSearches("Bob", [], ["bob"]), ["Bo"]);
});

test("a category row counts its live channels and viewers", () => {
  assert.equal(categoryNote(1, 1), "1 live channel, 1 viewer");
  assert.equal(categoryNote(3, 40), "3 live channels, 40 viewers");
  assert.equal(categoryNote(0, 0), "No live channels");
  assert.equal(categoryNote(undefined, undefined), "");
});

test("a leading @ and space are not part of the term", () => {
  assert.equal(bareTerm("  @Alice "), "Alice");
  assert.equal(bareTerm("@"), "@");
  assert.equal(bareTerm("a@b"), "a@b");
});

test("an exact channel name leads, ignoring case and a leading @", () => {
  const results: SearchResults = {
    ...none,
    channels: [
      { name: "Alice", broadcast: "alice.hang", live: true, viewers: 12 },
      { name: "alicia", broadcast: "alicia.hang", live: false, viewers: 0 },
    ],
  };
  assert.equal(leadChannel(results, "alice")?.broadcast, "alice.hang");
  assert.equal(leadChannel(results, "@ALICE")?.broadcast, "alice.hang");
  assert.equal(leadChannel(results, "ali"), undefined);
  assert.equal(leadChannel(results, "alic e"), undefined);
  assert.equal(leadChannel(none, "alice"), undefined);
});
