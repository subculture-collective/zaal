import assert from "node:assert/strict";
import { test } from "node:test";
import { breakNotice, breakRange } from "./schedule-break.ts";

const day = (value: string) =>
  new Date(`${value}T00:00`).toLocaleDateString(undefined, { dateStyle: "medium" });

test("a break runs to the end of its last day", () => {
  const range = breakRange("2035-07-10", "2035-07-12");
  assert.equal(Date.parse(range.starts_at), new Date("2035-07-10T00:00").getTime());
  assert.equal(Date.parse(range.ends_at), new Date("2035-07-13T00:00").getTime());
  const started = new Date("2035-07-11T12:00").getTime();
  assert.equal(breakNotice(range, started), `On a break until ${day("2035-07-12")}`);
  const before = new Date("2035-07-01T12:00").getTime();
  assert.equal(
    breakNotice(range, before),
    `On a break from ${day("2035-07-10")} until ${day("2035-07-12")}`,
  );
});
