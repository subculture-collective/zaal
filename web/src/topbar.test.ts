import assert from "node:assert/strict";
import { test } from "node:test";
import { barLinks, menuTarget, moreLinks } from "./topbar.ts";

const currentOf = (section: Parameters<typeof barLinks>[0]) =>
  barLinks(section)
    .filter((link) => link.current)
    .map((link) => link.label);

test("the bar holds Following and Browse, in that order", () => {
  assert.deepEqual(
    barLinks(undefined).map((link) => [link.label, link.href]),
    [
      ["Following", "/following.html"],
      ["Browse", "/directory.html"],
    ],
  );
});

test("Browse is current on the directory and on a category page", () => {
  assert.deepEqual(currentOf("directory"), ["Browse"]);
  assert.deepEqual(currentOf("category"), ["Browse"]);
});

test("Following is current on the Following page", () => {
  assert.deepEqual(currentOf("following"), ["Following"]);
});

test("no link is current on the home, account, channel and watch pages", () => {
  for (const section of ["home", "account", undefined] as const) {
    assert.deepEqual(currentOf(section), []);
  }
});

test("More lists About Zaal, Docs, Source and Support", () => {
  assert.deepEqual(
    moreLinks.map((link) => [link.label, link.href]),
    [
      ["About Zaal", "/about"],
      ["Docs", "/docs/"],
      ["Source", "https://github.com/subculture-collective/zaal"],
      ["Support", "https://subcult.tv/support"],
    ],
  );
});

test("the arrows step through a menu and wrap at both ends", () => {
  assert.equal(menuTarget("ArrowDown", 0, 3), 1);
  assert.equal(menuTarget("ArrowDown", 2, 3), 0);
  assert.equal(menuTarget("ArrowUp", 1, 3), 0);
  assert.equal(menuTarget("ArrowUp", 0, 3), 2);
});

test("with nothing focused, Down picks the first item and Up the last", () => {
  assert.equal(menuTarget("ArrowDown", -1, 3), 0);
  assert.equal(menuTarget("ArrowUp", -1, 3), 2);
});

test("Home and End jump to the ends; other keys and an empty menu do nothing", () => {
  assert.equal(menuTarget("Home", 2, 5), 0);
  assert.equal(menuTarget("End", 0, 5), 4);
  assert.equal(menuTarget("a", 0, 5), undefined);
  assert.equal(menuTarget("ArrowDown", -1, 0), undefined);
});
