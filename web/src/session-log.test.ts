import assert from "node:assert/strict";
import { test } from "node:test";
import { type Action, describeAction } from "./moderation.ts";
import { addToLog, filterLog, LOG_SIZE } from "./session-log.ts";

const action = (type: Action["type"], at_ms: number, extra: Partial<Action> = {}) =>
  ({ type, at_ms, channel: "chat:alice.hang", moderator: "", seq: 0, ...extra }) as Action;

test("an action seen twice is listed once, with the name from whichever copy had it", () => {
  const published = action("ban", 1000, { user_id: "u1" });
  const reply = action("ban", 1000, { user_id: "u1", moderator: "alice", user: "bob" });
  for (const [first, second] of [
    [published, reply],
    [reply, published],
  ]) {
    const log = addToLog(addToLog([], [first]), [second]);
    assert.equal(log.length, 1);
    assert.equal(log[0].moderator, "alice");
    assert.equal(log[0].user, "bob");
  }
});

test("a mode change stamped twice is one change, and a later or different one is not", () => {
  const slow = (at: number, slow_seconds: number) => action("slow", at, { slow_seconds });
  assert.equal(addToLog([], [slow(1000, 30), slow(1040, 30)]).length, 1);
  assert.equal(addToLog([], [slow(1000, 30), slow(1040, 0), slow(60_000, 30)]).length, 3);
});

test("the log is newest first, bounded, and holds only moderation", () => {
  const many = Array.from({ length: LOG_SIZE + 5 }, (_, i) => action("delete", i, { id: `m${i}` }));
  const log = addToLog([], [action("poll", 9e9), ...many]);
  assert.equal(log.length, LOG_SIZE);
  assert.equal(log[0].id, `m${LOG_SIZE + 4}`);
});

test("each filter keeps its kinds", () => {
  const log = addToLog(
    [],
    [
      action("delete", 1),
      action("clear", 2, { by: "mo" }),
      action("timeout", 3),
      action("ban", 4),
      action("unban", 5),
      action("delay", 6, { delay_seconds: 4 }),
      action("warn", 7),
      action("approve", 8),
    ],
  );
  const types = (filter: Parameters<typeof filterLog>[1]) =>
    filterLog(log, filter).map((a) => a.type);
  assert.deepEqual(types("deletes"), ["clear", "delete"]);
  assert.deepEqual(types("timeouts"), ["timeout"]);
  assert.deepEqual(types("bans"), ["unban", "ban"]);
  assert.deepEqual(types("modes"), ["delay"]);
  assert.deepEqual(types("warns"), ["warn"]);
  assert.equal(types("all").length, 8);
  assert.equal(log.find((a) => a.type === "clear")?.moderator, "mo");
  assert.match(describeAction(filterLog(log, "modes")[0]), /set the chat delay to 4 s/);
});
