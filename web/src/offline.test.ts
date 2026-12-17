import assert from "node:assert/strict";
import { test } from "node:test";
import {
  countMisses,
  isListed,
  lastBroadcast,
  lastBroadcastText,
  type OfflineState,
  showsOfflineCard,
} from "./offline.ts";
import type { Recording } from "./past.ts";

const recording = (id: string, startedAt: string | null, extra: Partial<Recording> = {}) => ({
  id,
  started_at: startedAt,
  duration_ms: 3_600_000,
  playlist: `/vod/${id}/index.m3u8`,
  ...extra,
});

test("a channel is listed by its broadcast or by the ladder's stream", () => {
  const channels = [{ broadcast: "alice.hang" }];
  assert.equal(isListed(channels, "alice.hang", "alice.hang"), true);
  assert.equal(isListed(channels, "alice.hang/transcode.hang", "alice.hang"), true);
  assert.equal(isListed(channels, "bob.hang", "bob.hang"), false);
  assert.equal(isListed([], "alice.hang", "alice.hang"), false);
});

test("answers that leave the channel out add up to two, and a listing clears them", () => {
  assert.equal(countMisses(0, false), 1);
  assert.equal(countMisses(1, false), 2);
  assert.equal(countMisses(2, false), 2);
  assert.equal(countMisses(2, true), 0);
  assert.equal(countMisses(0, true), 0);
});

const state: OfflineState = {
  channelExists: true,
  recordingRequested: false,
  recordingOpen: false,
  seenLive: false,
  misses: 1,
};

test("a channel never live on the page gets the card on the first answer that leaves it out", () => {
  assert.equal(showsOfflineCard({ ...state, misses: 0 }), false);
  assert.equal(showsOfflineCard(state), true);
});

test("a channel that was live waits for a second answer, so a reconnect shows no card", () => {
  assert.equal(showsOfflineCard({ ...state, seenLive: true, misses: 1 }), false);
  assert.equal(showsOfflineCard({ ...state, seenLive: true, misses: 2 }), true);
});

test("a broadcast that is no one's channel, a requested recording and an open one have no card", () => {
  assert.equal(showsOfflineCard({ ...state, channelExists: false }), false);
  assert.equal(showsOfflineCard({ ...state, recordingRequested: true }), false);
  assert.equal(showsOfflineCard({ ...state, recordingOpen: true }), false);
});

test("the last broadcast is the newest finished recording", () => {
  const older = recording("a", "2026-12-01T10:00:00Z");
  const newer = recording("b", "2026-12-05T10:00:00Z");
  assert.equal(lastBroadcast([older, newer])?.id, "b");
  assert.equal(
    lastBroadcast([recording("c", "2026-12-09T10:00:00Z", { live: true }), older])?.id,
    "a",
  );
  assert.equal(lastBroadcast([]), undefined);
  assert.equal(lastBroadcast(undefined), undefined);
});

test("the last broadcast reads with its title and how long ago it ended", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  // It began at 08:00 on the 7th and ran an hour, so it ended three days and three hours ago.
  const titled = recording("a", "2026-12-07T08:00:00Z", { title: " Speedrun night " });
  assert.equal(lastBroadcastText(titled, now), "Last broadcast: Speedrun night, 3 days ago");
  const older = recording("old", "2026-11-10T11:00:00Z");
  assert.equal(lastBroadcastText(older, now), "Last broadcast: 1 month ago");
  assert.equal(lastBroadcastText(older, now - 1), "Last broadcast: 29 days ago");
  assert.equal(lastBroadcastText(recording("bad", "invalid"), now), "Last broadcast");
  const untitled = recording("b", "2026-12-09T10:00:00Z");
  assert.equal(lastBroadcastText(untitled, now), "Last broadcast: yesterday");
  const ended = recording("c", "2026-12-10T11:50:00Z", { duration_ms: 600_000 });
  assert.equal(lastBroadcastText(ended, now), "Last broadcast: just now");
});

test("a recording without a capture clock or a title is just the last broadcast", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  assert.equal(lastBroadcastText(recording("a", null), now), "Last broadcast");
  assert.equal(
    lastBroadcastText(recording("a", null, { title: "Chess" }), now),
    "Last broadcast: Chess",
  );
});
