import assert from "node:assert/strict";
import { test } from "node:test";
import { isSelf, reportFor } from "./report.ts";

const line = {
  id: "M1",
  userId: "u-bob",
  user: "bob",
  text: "hello",
  receivedAtMs: 1_700_000_000_000,
};

test("a message report names the stream's message and keeps what was seen", () => {
  assert.deepEqual(reportFor("chat:alice.hang", { kind: "message", line }), {
    type: "chat_message",
    id: "alice.hang/M1",
    chat: { user_id: "u-bob", text: "hello", sent_at_ms: 1_700_000_000_000 },
  });
});

test("a user report names the stream and the account", () => {
  assert.deepEqual(reportFor("chat:alice.hang", { kind: "user", userId: "u-bob", name: "bob" }), {
    type: "chat_user",
    id: "alice.hang/u-bob",
  });
});

test("nobody reports themselves, in any letter case; a guest reports no one's own", () => {
  assert.equal(isSelf("Bob", "bob"), true);
  assert.equal(isSelf("alice", "bob"), false);
  assert.equal(isSelf(null, "bob"), false);
});
