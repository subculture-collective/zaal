import assert from "node:assert/strict";
import { test } from "node:test";
import { watchState } from "./watchState.ts";

const live = {
  channelExists: true,
  seenLive: true,
  misses: 0,
  recordingRequested: false,
  recordingLoading: false,
  recording: null,
  gated: false,
};

test("rewind keeps the live viewer but stops the live player until return", () => {
  const rewind = { ...live, recording: { live: true } };
  assert.deepEqual(watchState(rewind), {
    mode: "rewind",
    card: false,
    startLive: false,
    heartbeat: true,
  });
  assert.deepEqual(watchState({ ...rewind, recording: null }), {
    mode: "live",
    card: false,
    startLive: true,
    heartbeat: true,
  });
});

test("the gate takes precedence over offline and rewind", () => {
  for (const recording of [null, { live: true }]) {
    assert.deepEqual(watchState({ ...live, gated: true, misses: 2, recording }), {
      mode: "gated",
      card: recording === null,
      startLive: false,
      heartbeat: false,
    });
  }
});

test("a second miss stops counting live viewers, including on return from rewind", () => {
  assert.equal(watchState({ ...live, misses: 1 }).heartbeat, true);
  assert.deepEqual(watchState({ ...live, misses: 2 }), {
    mode: "offline",
    card: true,
    startLive: false,
    heartbeat: false,
  });
});

test("loading and finished recordings never count toward the live audience", () => {
  const requested = { ...live, misses: 2, recordingRequested: true };
  assert.deepEqual(watchState({ ...requested, recordingLoading: true }), {
    mode: "loading",
    card: false,
    startLive: false,
    heartbeat: false,
  });
  for (const recording of [{}, { live: false }]) {
    assert.deepEqual(watchState({ ...requested, recording }), {
      mode: "recording",
      card: false,
      startLive: false,
      heartbeat: false,
    });
  }
});
