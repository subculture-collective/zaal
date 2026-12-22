import assert from "node:assert/strict";
import { test } from "node:test";
import { countChars, formatWait, roomRules, sendBlock } from "./composer.ts";
import { describeRefusal, openRoom, refusedSend } from "./room.ts";

const NOW = 1_796_000_000_000;

test("counts characters as the chat service does", () => {
  assert.equal(countChars("abc"), 3);
  assert.equal(countChars("😀é"), 2);
});

test("a viewer in an open room can send", () => {
  assert.equal(sendBlock(openRoom, NOW), null);
});

test("a ban blocks with no end", () => {
  assert.deepEqual(sendBlock({ ...openRoom, banned: true, timeoutUntil: NOW + 5000 }, NOW), {
    text: "You are banned from this channel.",
  });
});

test("a time-out says how long is left, then ends", () => {
  const room = { ...openRoom, timeoutUntil: NOW + 252_000 };
  assert.deepEqual(sendBlock(room, NOW), {
    text: "You are timed out for another 4m 12s.",
    leftMs: 252_000,
  });
  assert.equal(sendBlock(room, NOW + 252_000), null);
});

test("slow mode counts down to the next message", () => {
  const room = { ...openRoom, slowSeconds: 30, nextSendAt: NOW + 12_400 };
  assert.equal(sendBlock(room, NOW)?.text, "Slow mode: you can send again in 13s.");
  assert.equal(sendBlock(room, NOW + 12_400), null);
});

test("followers-only chat stops a viewer who does not follow, then one who followed lately", () => {
  const on = { ...openRoom, followersOnly: true, followersSeconds: 600 };
  assert.deepEqual(sendBlock({ ...on, following: false }, NOW), {
    text: "Followers-only chat: follow this channel to chat.",
    follow: true,
  });
  const lately = { ...on, followedAt: NOW - 60_000 };
  assert.deepEqual(sendBlock(lately, NOW), {
    text: "Followers-only chat: you can chat in 9m.",
    leftMs: 540_000,
  });
  assert.equal(sendBlock(lately, NOW + 540_000), null);
  // Exempt, or followed at an unknown time: the service decides when they send.
  assert.equal(sendBlock({ ...on, followedAt: 0 }, NOW), null);
  // A ban says more than followers-only chat.
  assert.equal(sendBlock({ ...on, following: false, banned: true }, NOW)?.follow, undefined);
});

test("lists the room's rules", () => {
  assert.deepEqual(roomRules(openRoom), []);
  assert.deepEqual(roomRules({ ...openRoom, slowSeconds: 90, holdLinks: true }), [
    "Slow mode: one message every 1m 30s.",
    "Messages with links wait for a moderator.",
  ]);
  assert.deepEqual(roomRules({ ...openRoom, slowSeconds: 5, moderator: true }), [
    "Slow mode is on (5s); moderators skip it.",
  ]);
  assert.deepEqual(roomRules({ ...openRoom, emoteOnly: true }), [
    "Emote-only chat: send only emotes and emoji.",
  ]);
  assert.deepEqual(roomRules({ ...openRoom, emoteOnly: true, moderator: true }), [
    "Emote-only chat is on; moderators skip it.",
  ]);
  const followers = { ...openRoom, followersOnly: true };
  assert.deepEqual(roomRules(followers), ["Only followers can chat."]);
  assert.deepEqual(roomRules({ ...followers, followersSeconds: 604_800 }), [
    "Only those who have followed for 1 week can chat.",
  ]);
  assert.deepEqual(roomRules({ ...followers, moderator: true }), [
    "Followers-only chat is on (any follower); moderators skip it.",
  ]);
});

test("formats waits rounded up", () => {
  assert.equal(formatWait(1), "1s");
  assert.equal(formatWait(60_000), "1m");
  assert.equal(formatWait(3_600_000 + 300_000), "1h 5m");
  assert.equal(formatWait(14 * 86_400_000), "14d");
});

test("each refusal code gets its own message", () => {
  assert.equal(
    describeRefusal(429, "slow mode: one message every 2s; try again in 2s").text,
    "Slow mode: one message every 2s; try again in 2s.",
  );
  assert.match(describeRefusal(422, "your message contains a blocked term").text, /blocked word/);
  assert.equal(
    describeRefusal(423, "you are banned from this channel").text,
    "You are banned from this channel.",
  );
  assert.equal(describeRefusal(401, "sign in to send messages").text, "Sign in to send messages.");
  assert.equal(
    describeRefusal(415, "emote-only chat: send only emotes and emoji").text,
    "Emote-only chat: send only emotes and emoji.",
  );
  assert.equal(
    describeRefusal(424, "followers-only chat: you can chat in 4m").text,
    "Followers-only chat: you can chat in 4m.",
  );
  assert.equal(describeRefusal(0, "timeout").text, "Not sent: timeout");
});

test("send refusals use the code even when the wording changes", () => {
  const room = { ...openRoom, following: true };
  const ban = refusedSend(room, 425, "access denied");
  assert.equal(ban.room.banned, true);
  assert.equal(ban.sendError?.text, "Access denied.");
  assert.deepEqual(refusedSend(room, 427, "join first"), {
    room: { ...room, followersOnly: true, following: false },
    sendError: null,
  });
  for (const code of [426, 428]) {
    assert.deepEqual(refusedSend(room, code, "not banned, follow the channel later"), {
      room,
      sendError: { code, text: "Not banned, follow the channel later." },
    });
  }
});

test("a channel asking for a confirmed email links to the account page", () => {
  assert.deepEqual(
    describeRefusal(432, "this channel asks chatters to confirm their email address first"),
    {
      code: 432,
      text: "This channel asks chatters to confirm their email address first.",
      link: { href: "/account#confirm-email", label: "Confirm your email address" },
    },
  );
});

test("legacy servers distinguish restrictions by message", () => {
  assert.equal(refusedSend(openRoom, 423, "you are banned").room.banned, true);
  assert.equal(refusedSend(openRoom, 423, "timed out").room, openRoom);
  assert.equal(refusedSend(openRoom, 424, "follow the channel").sendError, null);
  assert.equal(refusedSend(openRoom, 424, "wait 5m").room, openRoom);
});

test("the chat delay is named to those it holds and to moderators", () => {
  assert.deepEqual(roomRules({ ...openRoom, delaySeconds: 4 }), [
    "Chat delay: others see messages after 4s.",
  ]);
  assert.deepEqual(roomRules({ ...openRoom, delaySeconds: 2, moderator: true }), [
    "Chat delay is on (2s); moderators see messages at once.",
  ]);
});

test("a VIP is told which limits pass them by", () => {
  const room = { ...openRoom, vip: true, slowSeconds: 5, holdLinks: true, followersOnly: true };
  assert.deepEqual(roomRules(room), [
    "Slow mode is on (5s); VIPs skip it.",
    "Messages with links are held for review; VIPs skip it.",
    "Followers-only chat is on (any follower); VIPs skip it.",
  ]);
});
