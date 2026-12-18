import assert from "node:assert/strict";
import { test } from "node:test";
import { noFilters } from "./browse.ts";
import { browseTabPage, categoryTiles, livePage, parseBrowseTab } from "./browse-tabs.ts";

test("Browse opens on Categories, and the tab is read from the address", () => {
  assert.equal(parseBrowseTab(""), "categories");
  assert.equal(parseBrowseTab("?tab=categories"), "categories");
  assert.equal(parseBrowseTab("?tab=live"), "live");
  assert.equal(parseBrowseTab("?tab=nope"), "categories");
});

test("a link from before the tabs, with a sort or filter, opens Live channels", () => {
  assert.equal(parseBrowseTab("?sort=recent"), "live");
  assert.equal(parseBrowseTab("?sort=viewers"), "live");
  assert.equal(parseBrowseTab("?lang=fr"), "live");
  assert.equal(parseBrowseTab("?tag=pb"), "live");
  assert.equal(parseBrowseTab("?mature=only"), "live");
  assert.equal(parseBrowseTab("?sort=recent&tag=pb&mature=hide"), "live");
  // A parameter that is not the list's does not change the tab, and a named tab wins.
  assert.equal(parseBrowseTab("?utm=x"), "categories");
  assert.equal(parseBrowseTab("?tab=categories&sort=recent"), "categories");
});

test("the live list's address is the old one, or ?tab=live when nothing is chosen", () => {
  assert.equal(livePage(), "/directory.html?tab=live");
  assert.equal(livePage("viewers", noFilters), "/directory.html?tab=live");
  assert.equal(livePage("recent"), "/directory.html?sort=recent");
  assert.equal(
    livePage("recent", { lang: "en", tag: "pb", mature: "hide" }),
    "/directory.html?sort=recent&lang=en&tag=pb&mature=hide",
  );
  // Every address the list makes reads back as the live tab.
  for (const address of [
    livePage(),
    livePage("recent"),
    livePage("viewers", { ...noFilters, lang: "fr" }),
  ]) {
    assert.equal(parseBrowseTab(new URL(address, "http://x").search), "live");
  }
});

test("the tab addresses", () => {
  assert.equal(browseTabPage("clips"), "/directory.html?tab=clips");
  assert.equal(parseBrowseTab("?tab=clips&sort=hot"), "clips");
  assert.equal(browseTabPage("categories"), "/directory.html");
  assert.equal(browseTabPage("live"), "/directory.html?tab=live");
});

test("a tile for each category, most watched first, ties by name", () => {
  const tiles = categoryTiles([
    { category: "Music", viewers: 3 },
    { category: "Just Chatting", viewers: 10 },
    { category: "just-chatting", viewers: 2 },
    { category: "Art", viewers: 15 },
    { category: "Zine", viewers: 12 },
    { category: "", viewers: 99 },
    { category: "  ", viewers: 99 },
    // An older control plane sends no category at all.
    { viewers: 99 },
  ]);
  assert.deepEqual(tiles, [
    { name: "Art", slug: "art", viewers: 15, channels: 1 },
    { name: "Just Chatting", slug: "just-chatting", viewers: 12, channels: 2 },
    { name: "Zine", slug: "zine", viewers: 12, channels: 1 },
    { name: "Music", slug: "music", viewers: 3, channels: 1 },
  ]);
});

test("the most watched channel spells the category, and spaces are tidied", () => {
  const [tile] = categoryTiles([
    { category: "just  chatting", viewers: 1 },
    { category: " Just Chatting ", viewers: 5 },
  ]);
  assert.deepEqual(tile, { name: "Just Chatting", slug: "just-chatting", viewers: 6, channels: 2 });
});

test("no live channel, no tiles", () => {
  assert.deepEqual(categoryTiles([]), []);
});
