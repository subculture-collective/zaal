import assert from "node:assert/strict";
import { test } from "node:test";
import { hashOf, tabAfterKey, tabFromHash, tabsFor } from "./account-tabs.ts";

test("every account has Profile, Security and Preferences, and only a streamer or admin has Channel", () => {
  assert.deepEqual(tabsFor("viewer"), ["profile", "security", "preferences"]);
  assert.deepEqual(tabsFor("streamer"), ["profile", "security", "preferences", "channel"]);
  assert.deepEqual(tabsFor("admin"), ["profile", "security", "preferences", "channel"]);
});

test("a fragment names its tab", () => {
  const tabs = tabsFor("streamer");
  assert.equal(tabFromHash("#profile", tabs), "profile");
  assert.equal(tabFromHash("#security", tabs), "security");
  assert.equal(tabFromHash("#preferences", tabs), "preferences");
  assert.equal(tabFromHash("#channel", tabs), "channel");
  assert.equal(tabFromHash("security", tabs), "security");
});

test("no fragment, an unknown one or a tab the viewer lacks opens the first tab", () => {
  const viewer = tabsFor("viewer");
  assert.equal(tabFromHash("", viewer), "profile");
  assert.equal(tabFromHash("#", viewer), "profile");
  assert.equal(tabFromHash("#nothing", viewer), "profile");
  assert.equal(tabFromHash("#channel", viewer), "profile");
  assert.equal(tabFromHash("#Security", viewer), "profile");
  assert.equal(tabFromHash("#security=x", viewer), "profile");
});

test("hashOf and tabFromHash agree", () => {
  for (const tab of tabsFor("streamer"))
    assert.equal(tabFromHash(hashOf(tab), tabsFor("streamer")), tab);
});

test("the arrow keys move between tabs and wrap", () => {
  const tabs = tabsFor("streamer");
  assert.equal(tabAfterKey(tabs, "profile", "ArrowRight"), "security");
  assert.equal(tabAfterKey(tabs, "channel", "ArrowRight"), "profile");
  assert.equal(tabAfterKey(tabs, "profile", "ArrowLeft"), "channel");
  assert.equal(tabAfterKey(tabs, "security", "ArrowLeft"), "profile");
  assert.equal(tabAfterKey(tabs, "security", "Home"), "profile");
  assert.equal(tabAfterKey(tabs, "security", "End"), "channel");
});

test("other keys, and a current tab the viewer lacks, move nowhere", () => {
  const viewer = tabsFor("viewer");
  assert.equal(tabAfterKey(viewer, "profile", "Enter"), undefined);
  assert.equal(tabAfterKey(viewer, "profile", "ArrowDown"), undefined);
  assert.equal(tabAfterKey(viewer, "channel", "ArrowRight"), undefined);
});
