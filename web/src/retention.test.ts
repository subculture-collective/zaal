import assert from "node:assert/strict";
import { test } from "node:test";
import { removalNote } from "./retention.ts";

test("says when a recording goes", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  const note = (at: string, highlighted?: boolean) =>
    removalNote({ at, highlighted }, now, (date) => date.toISOString().slice(0, 10));
  assert.equal(note("2026-01-17T12:00:00Z"), "Removed after 2026-01-17.");
  assert.equal(note("2026-01-10T11:00:00Z"), "Due to be removed.");
  assert.equal(
    note("2026-02-09T12:00:00Z", true),
    "Its highlights keep it until 2026-02-09, when the platform removes it.",
  );
});
