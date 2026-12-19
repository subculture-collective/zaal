import assert from "node:assert/strict";
import test from "node:test";
import { shareLink } from "../share.ts";

test("shareLink uses the complete recording unless a timestamp is selected", () => {
  assert.equal(
    shareLink("https://zaal.test/?recording=1", "https://zaal.test/?recording=1&t=42", false),
    "https://zaal.test/?recording=1",
  );
  assert.equal(
    shareLink("https://zaal.test/?recording=1", "https://zaal.test/?recording=1&t=42", true),
    "https://zaal.test/?recording=1&t=42",
  );
});

test("shareLink stays with the supplied URL without a timestamp", () => {
  assert.equal(
    shareLink("https://zaal.test/?broadcast=me", undefined, true),
    "https://zaal.test/?broadcast=me",
  );
});
