import assert from "node:assert/strict";
import { test } from "node:test";
import { wrap } from "./wrap.ts";

const rows = (widths: number[], most: number) =>
  wrap(
    widths.map((width) => ({ width })),
    most,
  ).map((row) => row.map(({ width }) => width));

test("a row takes the pieces that fit, and the rest go below", () => {
  assert.deepEqual(rows([40, 30, 30, 50, 60], 100), [[40, 30, 30], [50], [60]]);
  assert.deepEqual(rows([], 100), []);
});

test("a piece wider than a row has one of its own", () => {
  assert.deepEqual(rows([40, 250, 10], 100), [[40], [250], [10]]);
});
