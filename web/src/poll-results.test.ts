import assert from "node:assert/strict";
import test from "node:test";
import { pollResult } from "./poll-results.ts";

const poll = {
  id: "p",
  question: "Next?",
  choices: ["Jazz", "Rock", "Folk"],
  cost: 0,
  ends_at: "2026-01-10T18:00:00Z",
  voted: false,
};

test("a closed poll names its winners", () => {
  assert.partialDeepStrictEqual(pollResult({ ...poll, votes: [1, 4, 2] }), {
    id: "poll:p",
    name: "Rock",
    amount: "4",
  });
  assert.equal(pollResult({ ...poll, votes: [2, 0, 2] })?.name, "Jazz and Folk");
  assert.equal(pollResult({ ...poll, votes: [0, 0, 0] }), undefined);
});
