import assert from "node:assert/strict";
import test from "node:test";
import { alertLimit, alertQueue } from "./alert-queue.ts";

test("bounded FIFO discards oldest waiting alerts and remembers recent IDs", () => {
  const shown: string[] = [];
  const finish: Array<() => void> = [];
  const receive = alertQueue(2, (text, done) => {
    shown.push(text);
    finish.push(done);
  });
  receive({ id: "ignored", type: "live", at: 1 });
  const clip = { id: "a", type: "clip" as const, at: 2, value: "private-id" };
  receive(clip);
  receive(clip);
  receive({ id: "b", type: "follow", at: 3 });
  for (let i = 0; i < 40; i++)
    receive({ id: String(i), type: "follow", value: String(i), at: i + 4 });
  assert.deepEqual(shown, ["New clip", "Someone followed"]);
  finish[0]();
  receive(clip);
  for (let i = 1; i < finish.length; i++) finish[i]();
  assert.equal(shown.length, 34);
  assert.equal(shown[2], "8 followed");
  assert.equal(shown.at(-1), "39 followed");
  assert.deepEqual([null, "0", "-1", "6", "3", "1"].map(alertLimit), [2, 2, 2, 2, 3, 1]);
});

test("show incoming raids only", () => {
  const shown: string[] = [];
  const receive = alertQueue(2, (text) => shown.push(text));
  receive({ type: "raid.out", id: "out", at: 1 });
  receive({ type: "raid.in", id: "in", at: 2, value: "Raid from Alice with 42 viewers" });
  assert.deepEqual(shown, ["Raid from Alice with 42 viewers"]);
});
