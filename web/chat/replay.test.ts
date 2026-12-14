import assert from "node:assert/strict";
import { test } from "node:test";
import { loadReplay, type ReplayMessage, reached, replayLine, videoTimeMs } from "./replay.ts";

const message = (id: string, at: number): ReplayMessage => ({
  id,
  user_id: "u-alice",
  user: "alice",
  text: id,
  color: "teal",
  badges: [],
  received_at_ms: at,
});

test("loadReplay follows the pages and sorts by server time", async () => {
  const calls: unknown[] = [];
  const pages = [
    { messages: [message("a", 10), message("c", 30)], next: 7 },
    // Approved late, so logged after c.
    { messages: [message("b", 20)], next: 0 },
  ];
  const got = await loadReplay(
    async (method, data) => {
      calls.push({ method, data });
      return { data: pages[calls.length - 1] };
    },
    "chat:alice.hang",
    5,
    50,
  );
  assert.deepEqual(
    got.map((m) => m.id),
    ["a", "b", "c"],
  );
  assert.deepEqual(calls, [
    {
      method: "chat:replay",
      data: { channel: "chat:alice.hang", from_ms: 5, to_ms: 50, after: 0 },
    },
    {
      method: "chat:replay",
      data: { channel: "chat:alice.hang", from_ms: 5, to_ms: 50, after: 7 },
    },
  ]);
});

test("reached counts the messages at or before the frame's time", () => {
  const messages = [message("a", 10), message("b", 20), message("c", 20), message("d", 30)];
  assert.equal(reached(messages, 9), 0);
  assert.equal(reached(messages, 10), 1);
  assert.equal(reached(messages, 25), 3);
  assert.equal(reached(messages, 99), 4);
  // Seeking back hides them again.
  assert.equal(reached(messages, 15), 1);
  assert.equal(reached(messages, undefined), 4);
  assert.equal(reached([], 10), 0);
});

test("videoTimeMs is the inverse of the frame time the replay reaches messages by", () => {
  const recording = { startedMs: 1_000_000, durationMs: 60_000 };
  const messages = [10_000, 56_600, 59_999].map((at, i) => message(`m${i}`, 1_000_000 + at));
  for (const m of messages) {
    const at = videoTimeMs(m.received_at_ms, recording);
    // Playing there reaches that message, and a frame before it does not.
    assert.equal(reached(messages, recording.startedMs + at), messages.indexOf(m) + 1);
    assert.equal(reached(messages, recording.startedMs + at - 1), messages.indexOf(m));
  }
  assert.equal(videoTimeMs(1_056_600, recording), 56_600);
});

test("videoTimeMs keeps a message inside the recording", () => {
  const recording = { startedMs: 1_000_000, durationMs: 60_000 };
  // Sent before the first frame, as on a recording that began after the chat did.
  assert.equal(videoTimeMs(999_000, recording), 0);
  assert.equal(videoTimeMs(1_000_000, recording), 0);
  // After the last frame.
  assert.equal(videoTimeMs(1_060_000, recording), 60_000);
  assert.equal(videoTimeMs(1_090_000, recording), 60_000);
  // A fraction of a millisecond is rounded.
  assert.equal(videoTimeMs(1_000_000.4, recording), 0);
});

test("replayLine gives the video time only beside a recording", () => {
  const m = message("a", 1_012_345);
  assert.equal(replayLine(m, 0).videoMs, undefined);
  assert.equal("videoMs" in replayLine(m, 0), false);
  assert.equal(replayLine(m, 0, { startedMs: 1_000_000, durationMs: 60_000 }).videoMs, 12_345);
});
