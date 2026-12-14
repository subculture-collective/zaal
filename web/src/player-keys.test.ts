import assert from "node:assert/strict";
import test from "node:test";
import { SHORTCUTS as CHAT_SHORTCUTS } from "../chat/shortcuts.ts";
import {
  type Offer,
  offeredKeys,
  PLAYER_KEYS,
  type Place,
  type PlayerAction,
  type Press,
  playerAction,
} from "./player-keys.ts";

const everything: Offer = { pip: true, theater: true, seek: true, clip: true };
const nothing: Offer = { pip: false, theater: false, seek: false, clip: false };
const page: Place = { tag: "BODY", editable: false, inDialog: false };

/** A press of `key`, with the physical key a US keyboard would send. */
function press(key: string, over: Partial<Press> = {}): Press {
  return {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    ...over,
  };
}

const alt = (over: Partial<Press> = {}) => press("x", { code: "KeyX", altKey: true, ...over });

test("every action has one row, and every row has a label, keys and chords", () => {
  const actions: PlayerAction[] = [
    "play",
    "mute",
    "fullscreen",
    "pip",
    "theater",
    "volumeUp",
    "volumeDown",
    "back",
    "forward",
    "clip",
    "help",
  ];
  assert.deepEqual([...PLAYER_KEYS.map((row) => row.action)].sort(), [...actions].sort());
  for (const row of PLAYER_KEYS) {
    assert.ok(row.label.length > 0, row.action);
    assert.ok(row.keys.length > 0, row.action);
    assert.ok(row.chords.length > 0, row.action);
  }
});

test("the keys the handler acts on are all listed", () => {
  const listed = (key: string) => playerAction(press(key), page, everything);
  assert.equal(listed("k"), "play");
  assert.equal(listed(" "), "play");
  assert.equal(listed("m"), "mute");
  assert.equal(listed("f"), "fullscreen");
  assert.equal(listed("i"), "pip");
  assert.equal(listed("t"), "theater");
  assert.equal(listed("j"), "back");
  assert.equal(listed("l"), "forward");
  assert.equal(listed("ArrowLeft"), "back");
  assert.equal(listed("ArrowRight"), "forward");
  assert.equal(listed("ArrowUp"), "volumeUp");
  assert.equal(listed("ArrowDown"), "volumeDown");
  assert.equal(listed("?"), "help");
  assert.equal(playerAction(alt(), page, everything), "clip");
});

test("each row's own chords find that row, and no chord is in two rows", () => {
  const seen = new Set<string>();
  for (const row of PLAYER_KEYS) {
    for (const chord of row.chords) {
      const found =
        "code" in chord
          ? playerAction(press("x", { code: chord.code, altKey: true }), page, everything)
          : playerAction(press(chord.key), page, everything);
      assert.equal(found, row.action);
      const id = "code" in chord ? `alt+${chord.code}` : chord.key;
      assert.ok(!seen.has(id), `${id} is in two rows`);
      seen.add(id);
    }
  }
});

test("the dialog's keys name the chords", () => {
  const shown: Record<string, string> = {
    Space: " ",
    "↑": "ArrowUp",
    "↓": "ArrowDown",
    "←": "ArrowLeft",
    "→": "ArrowRight",
    "Alt+X": "KeyX",
  };
  for (const row of PLAYER_KEYS) {
    const names = row.chords.map((chord) => ("code" in chord ? chord.code : chord.key));
    assert.deepEqual(
      row.keys.map((key) => shown[key] ?? key),
      names,
      row.action,
    );
  }
});

test("a letter matches in either case, and Shift is free", () => {
  assert.equal(playerAction(press("K"), page, everything), "play");
  assert.equal(playerAction(press("K", { shiftKey: true }), page, everything), "play");
  assert.equal(playerAction(press("ArrowUp", { shiftKey: true }), page, everything), "volumeUp");
});

test("? opens the list whichever way the layout makes it", () => {
  // US: Shift+/. German: Shift+ß. Both send key "?".
  assert.equal(
    playerAction(press("?", { code: "Slash", shiftKey: true }), page, everything),
    "help",
  );
  assert.equal(
    playerAction(press("?", { code: "Minus", shiftKey: true }), page, everything),
    "help",
  );
  assert.equal(playerAction(press("?", { ctrlKey: true }), page, everything), undefined);
  assert.equal(playerAction(press("?", { metaKey: true }), page, everything), undefined);
  assert.equal(playerAction(press("/"), page, everything), undefined);
});

test("Alt+X is the clip key, by physical key, and only that", () => {
  assert.equal(playerAction(alt(), page, everything), "clip");
  // Option+X types a symbol on macOS: the key is not "x".
  assert.equal(playerAction(alt({ key: "≈" }), page, everything), "clip");
  assert.equal(playerAction(alt({ altKey: false }), page, everything), undefined);
  assert.equal(playerAction(alt({ code: "KeyZ" }), page, everything), undefined);
  assert.equal(playerAction(alt({ ctrlKey: true }), page, everything), undefined);
  assert.equal(playerAction(alt({ metaKey: true }), page, everything), undefined);
  assert.equal(playerAction(alt({ shiftKey: true }), page, everything), undefined);
  // Alt turns the other keys off.
  assert.equal(playerAction(press("k", { altKey: true }), page, everything), undefined);
});

test("Ctrl and Meta leave the browser's own shortcuts alone", () => {
  for (const key of ["k", "m", "f", "i", "t", "j", "l", "ArrowUp", "?"]) {
    assert.equal(playerAction(press(key, { ctrlKey: true }), page, everything), undefined, key);
    assert.equal(playerAction(press(key, { metaKey: true }), page, everything), undefined, key);
  }
});

test("typing in a field or a dialog is ignored", () => {
  const places: Place[] = [
    { tag: "INPUT", inputType: "text", editable: false, inDialog: false },
    { tag: "input", inputType: "search", editable: false, inDialog: false },
    { tag: "TEXTAREA", editable: false, inDialog: false },
    { tag: "SELECT", editable: false, inDialog: false },
    { tag: "DIV", editable: true, inDialog: false },
    { tag: "BUTTON", editable: false, inDialog: true },
  ];
  for (const where of places) {
    for (const key of ["k", " ", "m", "?", "ArrowUp"]) {
      assert.equal(playerAction(press(key), where, everything), undefined, `${where.tag} ${key}`);
    }
    assert.equal(playerAction(alt(), where, everything), undefined, where.tag);
  }
});

test("a range input is not typing, so the volume slider keeps the keys", () => {
  const slider: Place = { tag: "INPUT", inputType: "range", editable: false, inDialog: false };
  assert.equal(playerAction(press("m"), slider, everything), "mute");
  assert.equal(playerAction(press("?"), slider, everything), "help");
});

test("Space on a focused button presses the button, not the player", () => {
  const button: Place = { tag: "BUTTON", editable: false, inDialog: false };
  assert.equal(playerAction(press(" "), button, everything), undefined);
  assert.equal(playerAction(press("k"), button, everything), "play");
});

test("a press something already handled is left alone", () => {
  assert.equal(
    playerAction(press("ArrowDown", { defaultPrevented: true }), page, everything),
    undefined,
  );
  assert.equal(playerAction(alt({ defaultPrevented: true }), page, everything), undefined);
});

test("keys for what the page does not offer do nothing, and are not listed", () => {
  assert.equal(playerAction(press("t"), page, nothing), undefined);
  assert.equal(playerAction(press("j"), page, nothing), undefined);
  assert.equal(playerAction(press("ArrowRight"), page, nothing), undefined);
  assert.equal(playerAction(press("i"), page, nothing), undefined);
  assert.equal(playerAction(alt(), page, nothing), undefined);
  assert.equal(playerAction(press("k"), page, nothing), "play");
  assert.deepEqual(
    offeredKeys(nothing).map((row) => row.action),
    ["play", "mute", "volumeUp", "volumeDown", "fullscreen", "help"],
  );
  assert.equal(offeredKeys(everything).length, PLAYER_KEYS.length);
  assert.deepEqual(
    offeredKeys({ ...nothing, clip: true }).map((row) => row.action),
    ["play", "mute", "volumeUp", "volumeDown", "fullscreen", "clip", "help"],
  );
});

test("the chat column's keys are not the player's", () => {
  for (const row of CHAT_SHORTCUTS) {
    for (const key of row.match) {
      assert.equal(playerAction(press(key), page, everything), undefined, key);
    }
  }
});
