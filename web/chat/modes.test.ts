import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FOLLOWER_MODES,
  followerChoices,
  followerLabel,
  modsChannel,
  parseFollowerAge,
  SLOW_MODES,
  slowChoices,
  slowLabel,
} from "./modes.ts";

test("slow mode lengths read as Twitch's menu does", () => {
  assert.deepEqual(SLOW_MODES.map(slowLabel), [
    "Off",
    "5 s",
    "10 s",
    "30 s",
    "1 min",
    "2 min",
    "5 min",
  ]);
  assert.equal(slowLabel(90), "90 s");
});

test("a length set elsewhere is listed in its place", () => {
  assert.equal(slowChoices(30), SLOW_MODES);
  assert.deepEqual(slowChoices(45), [0, 5, 10, 30, 45, 60, 120, 300]);
});

test("follow ages read in the largest whole unit", () => {
  assert.deepEqual(FOLLOWER_MODES.map(followerLabel), [
    "Any follower",
    "10 minutes",
    "30 minutes",
    "1 hour",
    "1 day",
    "1 week",
    "1 month",
    "3 months",
  ]);
  assert.equal(followerLabel(90), "90 seconds");
  assert.equal(followerLabel(1_209_600), "2 weeks");
});

test("a follow age set elsewhere is listed in its place, and off lists the menu's", () => {
  assert.equal(followerChoices(-1), FOLLOWER_MODES);
  assert.equal(followerChoices(3600), FOLLOWER_MODES);
  assert.deepEqual(followerChoices(7200).slice(3, 6), [3600, 7200, 86_400]);
});

test("follow ages typed after /followers", () => {
  assert.equal(parseFollowerAge("10m"), 600);
  assert.equal(parseFollowerAge("1H"), 3600);
  assert.equal(parseFollowerAge("2d"), 172_800);
  assert.equal(parseFollowerAge("1w"), 604_800);
  assert.equal(parseFollowerAge("3mo"), 7_776_000);
  assert.equal(parseFollowerAge("45"), 45);
  for (const bad of ["", "m", "1y", "1.5h", "-1m", "10 m"])
    assert.equal(parseFollowerAge(bad), null);
});

test("moderators read delayed messages on the channel's mods channel", () => {
  assert.equal(modsChannel("chat:alice.hang"), "mods:alice.hang");
});
