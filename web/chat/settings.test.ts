import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultSettings,
  MAX_WORD_LENGTH,
  MAX_WORDS,
  parseSettings,
  parseWords,
  TEXT_SIZES,
} from "./settings.ts";

test("nothing saved, or something that is not ours, gives the defaults", () => {
  for (const raw of [null, "", "nope", "null", "7", '"x"', "[]"]) {
    assert.deepEqual(parseSettings(raw), defaultSettings, String(raw));
  }
});

test("saved settings are read back, and wrong kinds fall back one by one", () => {
  const saved = {
    textSize: "large",
    timestamps: false,
    compact: true,
    striped: "yes",
    colors: false,
    words: ["Zaal", 7, "zaal", " stream "],
    hidden: [{ id: "u1", name: "bob" }, { id: 2 }, null, { id: "u3", name: "cy" }],
    modes: false,
    mentionSound: true,
    pause: "scroll",
  };
  assert.deepEqual(parseSettings(JSON.stringify(saved)), {
    textSize: "large",
    timestamps: false,
    clock: "auto",
    badges: true,
    emoteAnimations: null,
    predictions: true,
    linkPreviews: true,
    compact: true,
    striped: false,
    colors: false,
    words: ["Zaal", "stream"],
    hidden: [
      { id: "u1", name: "bob" },
      { id: "u3", name: "cy" },
    ],
    modes: false,
    mentionSound: true,
    pause: "scroll",
  });
  assert.equal(parseSettings('{"textSize":"huge"}').textSize, "medium");
  // A sound nobody asked for would be a surprise.
  assert.equal(defaultSettings.mentionSound, false);
  assert.equal(parseSettings('{"pause":"always"}').pause, "hover");
});

test("words are split on commas and lines, trimmed, and each kept once", () => {
  assert.deepEqual(parseWords("Hello, world\n  HELLO ,, new year "), [
    "Hello",
    "world",
    "new year",
  ]);
  assert.deepEqual(parseWords(" , \n"), []);
});

test("the number and length of words are capped", () => {
  const many = Array.from({ length: MAX_WORDS + 5 }, (_, n) => `w${n}`).join(",");
  assert.equal(parseWords(many).length, MAX_WORDS);
  assert.equal(parseWords("x".repeat(MAX_WORD_LENGTH + 10))[0].length, MAX_WORD_LENGTH);
});

test("there are four text sizes, and a size saved by an older version still loads", () => {
  assert.deepEqual([...TEXT_SIZES], ["small", "medium", "large", "xlarge"]);
  for (const size of ["small", "medium", "large"]) {
    assert.equal(parseSettings(JSON.stringify({ textSize: size })).textSize, size);
  }
  assert.equal(parseSettings('{"textSize":"xlarge"}').textSize, "xlarge");
});

test("settings saved before the display settings existed keep their choices and get the new defaults", () => {
  // What version 0.1 saved: only the keys that existed then.
  const old = {
    textSize: "large",
    timestamps: false,
    compact: true,
    striped: true,
    colors: false,
    words: ["zaal"],
    hidden: [],
    modes: true,
    mentionSound: true,
    pause: "scroll",
  };
  assert.deepEqual(parseSettings(JSON.stringify(old)), {
    ...old,
    clock: "auto",
    badges: true,
    emoteAnimations: null,
    predictions: true,
    linkPreviews: true,
  });
});

test("the new display settings are read back, and wrong kinds fall back one by one", () => {
  const saved = parseSettings(
    JSON.stringify({ clock: "24", badges: false, emoteAnimations: false, linkPreviews: false }),
  );
  assert.equal(saved.clock, "24");
  assert.equal(saved.badges, false);
  assert.equal(saved.emoteAnimations, false);
  assert.equal(saved.linkPreviews, false);
  assert.equal(parseSettings('{"emoteAnimations":true}').emoteAnimations, true);
  const wrong = parseSettings(
    JSON.stringify({ clock: "36", badges: "no", emoteAnimations: "off", linkPreviews: 0 }),
  );
  assert.equal(wrong.clock, "auto");
  assert.equal(wrong.badges, true);
  assert.equal(wrong.emoteAnimations, null);
  assert.equal(wrong.linkPreviews, true);
});
