import assert from "node:assert/strict";
import { test } from "node:test";
import { createTabTitle } from "./tab-title.ts";

function tab(initial: string) {
  const state = { title: initial };
  const title = createTabTitle(
    () => state.title,
    (next) => {
      state.title = next;
    },
  );
  return { state, title };
}

test("the page's title shows, and a title that changes replaces it", () => {
  const { state, title } = tab("Zaal watch");
  title.setBase("One · alice · Zaal");
  assert.equal(state.title, "One · alice · Zaal");
  title.setBase("Two · alice · Zaal");
  assert.equal(state.title, "Two · alice · Zaal");
});

test("a mention count goes in front of the title and clears from it", () => {
  const { state, title } = tab("Zaal watch");
  title.setBase("One · alice · Zaal");
  title.setUnread(2);
  assert.equal(state.title, "(2) One · alice · Zaal");
  title.setUnread(0);
  assert.equal(state.title, "One · alice · Zaal");
});

test("a title set while mentions are unread keeps the count", () => {
  const { state, title } = tab("Zaal watch");
  title.setBase("One · alice · Zaal");
  title.setUnread(3);
  title.setBase("Two · alice · Zaal");
  assert.equal(state.title, "(3) Two · alice · Zaal");
  title.setUnread(0);
  assert.equal(state.title, "Two · alice · Zaal");
});

test("a count before the page names itself goes in front of the tab's own title", () => {
  const { state, title } = tab("Zaal chat");
  title.setUnread(1);
  assert.equal(state.title, "(1) Zaal chat");
  title.setBase("One · alice · Zaal");
  assert.equal(state.title, "(1) One · alice · Zaal");
  title.setUnread(0);
  assert.equal(state.title, "One · alice · Zaal");
});

test("a title that starts like a count is kept as the streamer wrote it", () => {
  const { state, title } = tab("Zaal watch");
  title.setBase("(5) Raid night · alice · Zaal");
  assert.equal(state.title, "(5) Raid night · alice · Zaal");
  title.setUnread(2);
  assert.equal(state.title, "(2) (5) Raid night · alice · Zaal");
  title.setUnread(0);
  assert.equal(state.title, "(5) Raid night · alice · Zaal");
});
