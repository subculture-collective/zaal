import assert from "node:assert/strict";
import { test } from "node:test";
import { searchDesk, settings } from "./desk-search.ts";
import { deskSections } from "./sections.ts";

test("slow finds the slow mode setting first", () => {
  const [first] = searchDesk("slow");
  assert.equal(first.label, "Slow mode");
  assert.equal(first.section.id, "mod-settings");
});

test("every section is found by its name", () => {
  for (const section of deskSections)
    assert.ok(
      searchDesk(section.label).some((result) => result.key === section.id),
      section.label,
    );
});

test("a search takes other words, any order and any case", () => {
  assert.equal(searchDesk("OBS key")[0].label, "Stream key");
  assert.equal(searchDesk("raffle")[0].label, "Giveaway");
});

test("no query and no match find nothing", () => {
  assert.deepEqual(searchDesk("  "), []);
  assert.deepEqual(searchDesk("zzzz"), []);
});

test("every setting has a key of its own", () => {
  const keys = settings.map((s) => `${s.section}:${s.label}`);
  assert.equal(new Set(keys).size, keys.length);
});
