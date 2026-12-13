import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { describeTarget, reasonLabel, sendReport, targetPage } from "./reports.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("sendReport posts the target, reason and note", async () => {
  let sent: RequestInit | undefined;
  globalThis.fetch = async (_url, init) => {
    sent = init;
    return Response.json({ status: "received" }, { status: 202 });
  };
  await sendReport({ type: "channel", id: "alice" }, "spam", "ads");
  assert.equal(sent?.method, "POST");
  assert.deepEqual(JSON.parse(String(sent?.body)), {
    target_type: "channel",
    target_id: "alice",
    reason: "spam",
    note: "ads",
  });
});

test("sendReport throws controld's reason", async () => {
  globalThis.fetch = async () => Response.json({ error: "sign in first" }, { status: 401 });
  await assert.rejects(sendReport({ type: "channel", id: "alice" }, "spam", ""), /sign in first/);
});

test("reports are worded for the list", () => {
  assert.equal(reasonLabel("self_harm"), "Self-harm");
  assert.equal(reasonLabel("new_reason"), "new_reason");
  assert.equal(
    describeTarget({ target_type: "broadcast", target_id: "alice.hang/20260101T120000Z" }),
    "broadcast alice.hang, 20260101T120000Z",
  );
});

test("a report of a clip links to the clip's page", () => {
  assert.equal(
    describeTarget({ target_type: "clip", target_id: "abcdefghijkl" }),
    "clip abcdefghijkl",
  );
  assert.equal(
    targetPage({ target_type: "clip", target_id: "abcdefghijkl" }),
    "/clip.html?id=abcdefghijkl",
  );
  assert.equal(targetPage({ target_type: "channel", target_id: "alice" }), undefined);
});

test("sendReport names a clip as the target", async () => {
  let sent: RequestInit | undefined;
  globalThis.fetch = async (_url, init) => {
    sent = init;
    return Response.json({ status: "received" }, { status: 202 });
  };
  await sendReport({ type: "clip", id: "abcdefghijkl" }, "spam", "");
  assert.deepEqual(JSON.parse(String(sent?.body)), {
    target_type: "clip",
    target_id: "abcdefghijkl",
    reason: "spam",
    note: "",
  });
});

test("sendReport sends what a chat report saw", async () => {
  let sent: RequestInit | undefined;
  globalThis.fetch = async (_url, init) => {
    sent = init;
    return Response.json({ status: "received" }, { status: 202 });
  };
  const chat = { user_id: "u-bob", text: "hello", sent_at_ms: 1_700_000_000_000 };
  await sendReport({ type: "chat_message", id: "alice.hang/M1", chat }, "harassment", "");
  assert.deepEqual(JSON.parse(String(sent?.body)), {
    target_type: "chat_message",
    target_id: "alice.hang/M1",
    reason: "harassment",
    note: "",
    chat,
  });
  await sendReport({ type: "chat_user", id: "alice.hang/u-bob" }, "spam", "");
  assert.equal("chat" in JSON.parse(String(sent?.body)), false);
});

test("a chat report is worded with its sender and links to the channel", () => {
  const chat = { channel: "alice.hang", user_id: "u-bob", user: "bob", text: "hello" };
  const message = { target_type: "chat_message", target_id: "alice.hang/M1", chat };
  assert.equal(describeTarget(message), "message from bob in alice.hang");
  assert.equal(
    describeTarget({ ...message, target_type: "chat_user" }),
    "chatter bob in alice.hang",
  );
  assert.equal(targetPage(message), "/?broadcast=alice.hang");
});
