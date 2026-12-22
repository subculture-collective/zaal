import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, type Entry, sentence } from "./activity-log.ts";

const entry = (type: string, more: Partial<Entry> = {}): Entry => ({
  seq: 1,
  type,
  at_ms: 1_000_000,
  moderator: "mona",
  ...more,
});

test("a changed title says who changed what to what", () => {
  const changes = [
    { field: "title", old: "Old", new: "New" },
    { field: "mature", old: "false", new: "true" },
  ];
  assert.equal(
    sentence(entry("channel_info", { changes })),
    "mona changed title from “Old” to “New”, and changed the mature flag from off to on",
  );
});

test("moderation and roles read as sentences", () => {
  assert.equal(
    sentence(entry("timeout", { user: "bob", until_ms: 1_600_000 })),
    "mona timed out bob for 10 minutes",
  );
  assert.equal(sentence(entry("slow", { slow_seconds: 0 })), "mona turned slow mode off");
  assert.equal(sentence(entry("vip", { user: "vera" })), "mona made vera a VIP");
});

test("times are relative, and never in the future", () => {
  assert.equal(ago(0, 30_000), "30 seconds ago");
  assert.equal(ago(0, 180_000), "3 minutes ago");
  assert.equal(ago(0, 2 * 3600_000), "2 hours ago");
  assert.equal(ago(0, 86400_000), "yesterday");
  assert.equal(ago(5_000, 0), "now");
});
