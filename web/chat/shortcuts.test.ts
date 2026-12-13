import assert from "node:assert/strict";
import { test } from "node:test";
import { TEXT_SIZES, type TextSize } from "./settings.ts";
import {
  type Place,
  type Press,
  SHORTCUTS,
  shortcutFor,
  stepTextSize,
  typing,
} from "./shortcuts.ts";

const press = (key: string, more: Partial<Press> = {}): Press => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  defaultPrevented: false,
  ...more,
});
const page: Place = { tag: "BODY", editable: false, inDialog: false };

test("each shortcut's key does its action from anywhere on the page", () => {
  const found = Object.fromEntries(
    ["c", "n", "+", "=", "-", "_", "e", "s"].map((key) => [key, shortcutFor(press(key), page)]),
  );
  assert.deepEqual(found, {
    c: "box",
    n: "newest",
    "+": "larger",
    "=": "larger",
    "-": "smaller",
    _: "smaller",
    e: "picker",
    s: "settings",
  });
  assert.equal(shortcutFor(press("c"), { ...page, tag: "button" }), "box");
});

test("a letter works in either letter case, but not with Shift held", () => {
  assert.equal(shortcutFor(press("C"), page), "box");
  assert.equal(shortcutFor(press("C", { shiftKey: true }), page), null);
  assert.equal(shortcutFor(press("+", { shiftKey: true }), page), "larger");
});

test("the player's keys are never taken", () => {
  for (const key of ["k", " ", "m", "f", "i", "t", "j", "l", "ArrowUp", "ArrowDown"]) {
    assert.equal(shortcutFor(press(key), page), null, key);
  }
  for (const shortcut of SHORTCUTS) {
    for (const key of shortcut.match) {
      assert.ok(!["k", " ", "m", "f", "i", "t", "j", "l"].includes(key), key);
      assert.ok(!key.startsWith("Arrow"), key);
    }
  }
});

test("nothing counts in a field, a select, a contenteditable or a dialog", () => {
  for (const place of [
    { ...page, tag: "input" },
    { ...page, tag: "TEXTAREA" },
    { ...page, tag: "select" },
    { ...page, editable: true },
    { ...page, inDialog: true },
  ]) {
    assert.ok(typing(place));
    assert.equal(shortcutFor(press("c"), place), null, JSON.stringify(place));
  }
  assert.equal(typing({ tag: "", editable: false, inDialog: false }), false);
});

test("Ctrl, Meta and Alt keep the browser's shortcuts, and a held or handled key does nothing", () => {
  for (const held of ["ctrlKey", "metaKey", "altKey"] as const) {
    assert.equal(shortcutFor(press("c", { [held]: true }), page), null, held);
  }
  assert.equal(shortcutFor(press("e", { repeat: true }), page), null);
  assert.equal(shortcutFor(press("e", { defaultPrevented: true }), page), null);
});

test("an unbound key is none", () => {
  for (const key of ["a", "1", "Enter", "Escape", "Tab", "?", "/"]) {
    assert.equal(shortcutFor(press(key), page), null, key);
  }
});

test("the text size steps and stops at the ends", () => {
  assert.equal(stepTextSize("medium", 1), "large");
  assert.equal(stepTextSize("medium", -1), "small");
  assert.equal(stepTextSize("large", 1), "xlarge");
  assert.equal(stepTextSize("xlarge", -1), "large");
  assert.equal(stepTextSize("xlarge", 1), "xlarge");
  assert.equal(stepTextSize("small", -1), "small");
  // Every size can be reached, one step at a time, from either end.
  const up = ["small"] as TextSize[];
  while (up.at(-1) !== stepTextSize(up.at(-1) as TextSize, 1)) {
    up.push(stepTextSize(up.at(-1) as TextSize, 1));
  }
  assert.deepEqual(up, [...TEXT_SIZES]);
});
