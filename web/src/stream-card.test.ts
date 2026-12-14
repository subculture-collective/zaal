import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_TAGS, cardTags, cardTitle, viewers } from "./stream-card.ts";

test("viewers says one viewer and N viewers", () => {
  assert.equal(viewers(0), "0 viewers");
  assert.equal(viewers(1), "1 viewer");
  assert.equal(viewers(2), "2 viewers");
  assert.equal(viewers(12_345), "12345 viewers");
});

test("a card shows at most four tags and counts the rest", () => {
  assert.equal(CARD_TAGS, 4);
  assert.deepEqual(cardTags(["a", "b", "c", "d"]), { shown: ["a", "b", "c", "d"], more: 0 });
  assert.deepEqual(cardTags(["a", "b", "c", "d", "e"]), { shown: ["a", "b", "c", "d"], more: 1 });
  assert.deepEqual(cardTags(["a", "b", "c", "d", "e", "f", "g"]), {
    shown: ["a", "b", "c", "d"],
    more: 3,
  });
});

test("tags keep their order and a card with none shows none", () => {
  assert.deepEqual(cardTags(["z", "a"]), { shown: ["z", "a"], more: 0 });
  assert.deepEqual(cardTags([]), { shown: [], more: 0 });
  assert.deepEqual(cardTags(undefined), { shown: [], more: 0 });
});

test("blank and repeated tags take no place", () => {
  assert.deepEqual(cardTags(["", "  ", "a", "a", " a ", "b"]), { shown: ["a", "b"], more: 0 });
  assert.deepEqual(cardTags(["a", "a", "b", "c", "d", "e"]), {
    shown: ["a", "b", "c", "d"],
    more: 1,
  });
});

test("the title is the streamer's, or names the channel", () => {
  assert.equal(cardTitle("Any% tonight", "Ann"), "Any% tonight");
  assert.equal(cardTitle("", "Ann"), "Ann is live");
  assert.equal(cardTitle("   ", "Ann"), "Ann is live");
  assert.equal(cardTitle(undefined, "Ann"), "Ann is live");
});
