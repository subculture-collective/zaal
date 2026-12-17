import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyLog, type Message, reduceLog } from "./message-log.ts";

function message(id: string, time: number): Message {
  return { id, user_id: "u", user: "Sam", text: id, received_at_ms: time, color: "", badges: [] };
}

test("a live approval replaces the pending send even when stale history follows", () => {
  const sent = message("one", 10);
  const pending = { ...sent, pending: true };
  const first = reduceLog(emptyLog(), { type: "sent", message: pending }, false);
  const live = reduceLog(first, { type: "batch", messages: [sent, sent], dropped: 3 }, false);
  const joined = reduceLog(
    live,
    {
      type: "history",
      data: { messages: [message("older", 5), sent], deleted: [], pending: [pending] },
    },
    false,
  );
  assert.deepEqual(
    joined.lines.map((l) => [l.id, l.pending]),
    [
      ["older", false],
      ["one", false],
    ],
  );
  assert.equal(joined.dropped, 3);
  assert.equal(first.pending.has("one"), true);
  assert.equal(first.seen.size, 0);
  assert.equal(first.lines[0].pending, true);
});

test("reconnect ignores pending lines and counts deletions toward full history", () => {
  const live = reduceLog(
    emptyLog(),
    {
      type: "batch",
      messages: [message("old", 1), { ...message("held", 90), pending: true }],
      dropped: 0,
    },
    false,
  );
  const reconnect = reduceLog(live, { type: "reconnect" }, false);
  const messages = Array.from({ length: 49 }, (_, i) => message(String(i), 10 + i));
  const next = reduceLog(
    reconnect,
    { type: "history", data: { messages, deleted: ["0"], pending: [] } },
    false,
  );
  assert.equal(next.lines[1].gap, true);
  assert.equal(next.lines[1].receivedAtMs, 9.5);
  assert.equal(next.lines[2].id, "1");
  assert.equal(reconnect.deleted.size, 0);
});

test("deletion redacts existing and late quotes, rejection leaves no placeholder", () => {
  const quote = { ...message("reply", 2), reply: { id: "one", user: "Sam", text: "one" } };
  const live = reduceLog(
    emptyLog(),
    {
      type: "batch",
      messages: [message("one", 1), quote, { ...message("held", 3), pending: true }],
      dropped: 0,
    },
    false,
  );
  const deleted = reduceLog(live, { type: "delete", id: "one" }, false);
  const rejected = reduceLog(deleted, { type: "reject", id: "held" }, false);
  const next = reduceLog(rejected, { type: "sent", message: { ...quote, id: "late" } }, false);
  assert.deepEqual(
    next.lines.map((l) => [l.text, l.reply?.text]),
    [
      ["", undefined],
      ["reply", ""],
      ["reply", ""],
    ],
  );
  assert.equal(reduceLog(live, { type: "delete", id: "one" }, true).lines[0].text, "one");
});

test("user and room clears suppress late arrivals through their service timestamps", () => {
  const live = reduceLog(emptyLog(), { type: "sent", message: message("old", 1) }, false);
  const cleared = reduceLog(live, { type: "clearUser", userId: "u", atMs: 5 }, false);
  assert.equal(cleared.lines[0].deleted, true);
  const late = reduceLog(cleared, { type: "sent", message: message("late", 5) }, false);
  assert.equal(late.lines.length, 1);
  const joined = reduceLog(
    late,
    {
      type: "history",
      data: {
        cleared_ms: 8,
        messages: [message("gone", 8), message("new", 9)],
        deleted: [],
        pending: [],
      },
    },
    false,
  );
  assert.deepEqual(
    joined.lines.map((l) => l.id),
    ["clear-8", "new"],
  );
  assert.equal(live.cleared.size, 0);
});
