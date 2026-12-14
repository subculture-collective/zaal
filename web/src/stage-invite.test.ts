import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultInviteLifetime,
  expiresAt,
  formatExpiry,
  guestNote,
  hostNote,
  inviteLifetimes,
} from "./stage-invite.ts";

test("offers 15 minutes, 1 hour, 8 hours and 24 hours, in seconds", () => {
  assert.deepEqual(
    inviteLifetimes.map((l) => [l.label, l.seconds]),
    [
      ["15 minutes", 900],
      ["1 hour", 3600],
      ["8 hours", 28_800],
      ["24 hours", 86_400],
    ],
  );
});

test("every choice is one the API accepts, and the default is among them", () => {
  // control/auth/stage.go: minInviteTTL and maxInviteTTL.
  for (const { seconds } of inviteLifetimes) {
    assert.ok(seconds >= 5 * 60 && seconds <= 24 * 60 * 60, `${seconds}`);
  }
  assert.ok(inviteLifetimes.some((l) => l.seconds === defaultInviteLifetime));
});

test("an expiry is the moment plus the lifetime", () => {
  const now = new Date("2026-12-13T10:00:00Z");
  assert.equal(expiresAt(now, 900).toISOString(), "2026-12-13T10:15:00.000Z");
  assert.equal(expiresAt(now, 86_400).toISOString(), "2026-12-14T10:00:00.000Z");
});

test("an expiry names the weekday only when it is not today", () => {
  const now = new Date("2026-12-13T10:00:00Z");
  const read = (seconds: number) => formatExpiry(expiresAt(now, seconds), now, "en-US", "UTC");
  assert.equal(read(900), "10:15 AM");
  assert.equal(read(8 * 3600), "6:00 PM");
  assert.equal(read(86_400), "Mon 10:00 AM");
});

test("the notes say guests are in the broadcast and recording, and when links stop", () => {
  for (const note of [hostNote, guestNote]) {
    assert.match(note, /broadcast/);
    assert.match(note, /recording/);
    assert.match(note, /expires/);
    assert.match(note, /revoke/);
  }
});
