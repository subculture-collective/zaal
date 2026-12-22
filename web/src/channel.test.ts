import assert from "node:assert/strict";
import { test } from "node:test";
import {
  broadcastOf,
  channelOf,
  channelPage,
  parseChannelLocation,
  parseChannelQuery,
  watchPage,
} from "./channel.ts";

test("channel names drop the .hang ending", () => {
  assert.equal(channelOf("alice.hang"), "alice");
  assert.equal(channelOf("alice"), "alice");
  assert.equal(channelOf("Alice.hang.hang"), "Alice.hang");
  assert.equal(channelOf("Alice.HANG"), "Alice.HANG");
  assert.equal(channelOf("Alice.hang/main.hang"), "Alice.hang/main");
  assert.equal(channelOf(""), "");
  assert.equal(broadcastOf("Alice"), "alice.hang");
});

test("the page address keeps the tab, and home needs none", () => {
  assert.equal(channelPage("alice.hang"), "/@alice");
  assert.equal(channelPage("alice.hang", "clips"), "/@alice?tab=clips");
});

test("the query is read back, and an unknown tab is home", () => {
  assert.deepEqual(parseChannelQuery("?name=alice&tab=about"), {
    name: "alice",
    tab: "about",
    sort: "recent",
    clips: { sort: "recent", window: "all" },
  });
  assert.deepEqual(parseChannelQuery("?name=alice&tab=nope"), {
    name: "alice",
    tab: "home",
    sort: "recent",
    clips: { sort: "recent", window: "all" },
  });
  assert.deepEqual(parseChannelQuery(""), {
    name: "",
    tab: "home",
    sort: "recent",
    clips: { sort: "recent", window: "all" },
  });
});

test("the videos sort is kept in the address, and recent needs none", () => {
  assert.equal(channelPage("alice.hang", "videos", "popular"), "/@alice?tab=videos&sort=popular");
  assert.equal(channelPage("alice.hang", "videos", "recent"), "/@alice?tab=videos");
  // Only the videos tab has a sort.
  assert.equal(channelPage("alice.hang", "clips", "popular"), "/@alice?tab=clips");
  assert.equal(parseChannelQuery("?name=alice&tab=videos&sort=popular").sort, "popular");
  assert.equal(parseChannelQuery("?name=alice&tab=videos&sort=nope").sort, "recent");
});

test("the clips sort and window are kept in the address, and the defaults need none", () => {
  assert.equal(
    channelPage("alice.hang", "clips", "recent", { sort: "top", window: "7d" }),
    "/@alice?tab=clips&sort=top&window=7d",
  );
  assert.equal(
    channelPage("alice.hang", "clips", "recent", { sort: "recent", window: "all" }),
    "/@alice?tab=clips",
  );
  // Only the clips tab has them.
  assert.equal(
    channelPage("alice.hang", "videos", "recent", { sort: "top", window: "24h" }),
    "/@alice?tab=videos",
  );
  assert.deepEqual(parseChannelQuery("?name=alice&tab=clips&sort=top&window=30d").clips, {
    sort: "top",
    window: "30d",
  });
  assert.deepEqual(parseChannelQuery("?name=alice&tab=clips&sort=nope&window=1y").clips, {
    sort: "recent",
    window: "all",
  });
});

test("clean channel paths retain the tab and legacy addresses still parse", () => {
  assert.deepEqual(parseChannelLocation("/@Ada%20Lovelace", "?tab=clips&sort=hot"), {
    name: "Ada Lovelace",
    tab: "clips",
    sort: "recent",
    clips: { sort: "hot", window: "all" },
  });
  assert.deepEqual(parseChannelLocation("/channel.html", "?name=alice&tab=about"), {
    name: "alice",
    tab: "about",
    sort: "recent",
    clips: { sort: "recent", window: "all" },
  });
  assert.equal(parseChannelLocation("/@bad%ZZ", "").name, "");
});

test("watch links keep the full broadcast and encode query characters", () => {
  assert.equal(watchPage("Alice.hang/a +&"), "/?broadcast=Alice.hang%2Fa+%2B%26");
});

test("the videos tab keeps its highlights filter in the address", () => {
  const page = channelPage("alice.hang", "videos", "highlights");
  assert.equal(page, "/@alice?tab=videos&filter=highlights");
  assert.equal(parseChannelLocation("/@alice", "?tab=videos&filter=highlights").sort, "highlights");
});
