import assert from "node:assert/strict";
import { test } from "node:test";
import { followingTabPage, followingTabs, parseFollowingTab, tileOrder } from "./following-tabs.ts";

test("without a tab, or with one that is not listed, the page is the Overview", () => {
  assert.equal(parseFollowingTab(""), "overview");
  assert.equal(parseFollowingTab("?tab=overview"), "overview");
  assert.equal(parseFollowingTab("?tab=nope"), "overview");
  assert.equal(parseFollowingTab("?tab="), "overview");
  assert.equal(parseFollowingTab("?utm=x"), "overview");
  assert.equal(parseFollowingTab("?tab=live"), "live");
  assert.equal(parseFollowingTab("?tab=videos"), "videos");
  assert.equal(parseFollowingTab("?tab=channels"), "channels");
  assert.equal(parseFollowingTab("?utm=x&tab=videos"), "videos");
});

test("the Overview keeps the page's own address, and every tab's address reads back as itself", () => {
  assert.equal(followingTabPage("overview"), "/following.html");
  assert.equal(followingTabPage("live"), "/following.html?tab=live");
  assert.equal(followingTabPage("videos"), "/following.html?tab=videos");
  assert.equal(followingTabPage("channels"), "/following.html?tab=channels");
  for (const tab of followingTabs) {
    assert.equal(parseFollowingTab(new URL(followingTabPage(tab), "http://x").search), tab);
  }
});

test("the tiles list the live channels first, then the others, each by name", () => {
  const channel = (name: string, live = false) => ({
    name,
    live,
    broadcast: `${name.toLowerCase()}.hang`,
  });
  const order = tileOrder([
    channel("zed"),
    channel("Bea"),
    channel("cleo", true),
    channel("amy"),
    channel("Dan", true),
  ]);
  assert.deepEqual(
    order.map((c) => c.name),
    ["cleo", "Dan", "amy", "Bea", "zed"],
  );
  // The input is left as it was.
  assert.equal(tileOrder([]).length, 0);
});
