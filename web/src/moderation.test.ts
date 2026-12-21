import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Action,
  addMessage,
  customTimeout,
  describeAction,
  MAX_SHOWN,
  MAX_TIMEOUT_SECONDS,
  type Message,
  restriction,
  TIMEOUT_PRESETS,
  withoutUser,
} from "./moderation.ts";

const message = (id: string, at: number): Message => ({
  id,
  channel: "chat:a.hang",
  user_id: `u-${id}`,
  user: `user-${id}`,
  text: id,
  received_at_ms: at,
});

const ids = (list: Message[]) => list.map((m) => m.id);

test("messages sit in server receive order, whatever order they arrive in", () => {
  let shown: Message[] = [];
  for (const m of [message("b", 20), message("c", 30), message("a", 10)]) {
    shown = addMessage(shown, m);
  }
  assert.deepEqual(ids(shown), ["a", "b", "c"]);
});

test("a timed-out or banned user's messages up to the action leave the list", () => {
  const theirs = (id: string, at: number) => ({ ...message(id, at), user_id: "u-x" });
  const shown = [theirs("a", 10), message("b", 20), theirs("c", 30), theirs("d", 40)];
  assert.deepEqual(ids(withoutUser(shown, "u-x", 30)), ["b", "d"]);
  assert.equal(withoutUser(shown, "u-nobody", 30), shown);
});

test("a message already shown is not added again", () => {
  const shown = [message("a", 10)];
  assert.equal(addMessage(shown, message("a", 10)), shown);
});

test("the oldest messages drop off past the limit", () => {
  let shown: Message[] = [];
  for (let i = 0; i < MAX_SHOWN + 5; i++) shown = addMessage(shown, message(`m${i}`, i));
  assert.equal(shown.length, MAX_SHOWN);
  assert.equal(shown[0]?.id, "m5");
});

test("an action reads as who did what, and where", () => {
  const base = { channel: "chat:a.hang", at_ms: 0, moderator: "mod", seq: 1 };
  const line = (action: Partial<Action> & Pick<Action, "type">) =>
    describeAction({ ...base, ...action });
  assert.match(line({ type: "automation", rule_id: "r1" }), /posted a message for rule r1 in/);
  assert.match(line({ type: "ban", user: "bob" }), /mod banned bob in chat:a\.hang$/);
  assert.match(
    line({ type: "removeSuggestion", id: "s1", user_id: "u1" }),
    /mod removed suggestion s1 from u1 in chat:a\.hang$/,
  );
  assert.match(
    line({
      type: "channel_info",
      changes: [
        { field: "title", old: "", new: "Any%" },
        { field: "mature", old: "false", new: "true" },
      ],
    }),
    /changed the title from “” to “Any%”, turned the mature flag on in/,
  );
  assert.match(line({ type: "deck_approve" }), /approved a deck submission in/);
  assert.match(line({ type: "deck_reject" }), /rejected a deck submission in/);
  assert.match(line({ type: "delete" }), /deleted a message from someone in/);
  assert.match(line({ type: "slow", slow_seconds: 30 }), /set slow mode to 30 s in/);
  assert.match(line({ type: "slow" }), /turned slow mode off in/);
  assert.match(line({ type: "links", hold_links: true }), /held messages with links in/);
  assert.match(
    line({ type: "followers", followers_only: true, followers_seconds: 600 }),
    /set followers-only chat to 10 minutes in/,
  );
  assert.match(line({ type: "followers" }), /turned followers-only chat off in/);
  assert.match(line({ type: "emoteonly", emote_only: true }), /turned emote-only chat on in/);
  assert.match(line({ type: "unban", user_id: "u1" }), /unbanned u1 in/);
  assert.match(line({ type: "clear" }), /mod cleared chat in chat:a\.hang$/);
});

const act = (type: Action["type"], extra: Partial<Action> = {}): Action => ({
  type,
  channel: "chat:a",
  at_ms: 0,
  moderator: "mod",
  seq: 1,
  ...extra,
});

test("a custom time-out is whole minutes, hours or days, up to 14 days", () => {
  assert.deepEqual(customTimeout(90, "minutes"), { seconds: 5400 });
  assert.deepEqual(customTimeout(14, "days"), { seconds: MAX_TIMEOUT_SECONDS });
  for (const [amount, unit] of [
    [0, "minutes"],
    [-5, "hours"],
    [1.5, "hours"],
    [Number.NaN, "days"],
    [15, "days"],
  ] as const) {
    assert.ok("error" in customTimeout(amount, unit), `${amount} ${unit}`);
  }
});

test("the presets are all valid lengths", () => {
  assert.deepEqual(
    TIMEOUT_PRESETS.map((preset) => preset.seconds),
    [60, 600, 3600, 86400],
  );
  for (const { seconds } of TIMEOUT_PRESETS) assert.ok(seconds <= MAX_TIMEOUT_SECONDS);
});

test("a user's standing in a channel comes from the latest actions there", () => {
  const now = 1000;
  assert.deepEqual(restriction([], "chat:a", now), { banned: false, timeoutUntil: 0 });
  // Newest first: a time-out on top of a ban leaves the ban.
  const both = [act("timeout", { until_ms: 5000 }), act("ban")];
  assert.deepEqual(restriction(both, "chat:a", now), { banned: true, timeoutUntil: 5000 });
  // An unban ends what came before it.
  assert.deepEqual(restriction([act("unban"), ...both], "chat:a", now), {
    banned: false,
    timeoutUntil: 0,
  });
  // Another channel's actions and a time-out that is over do not count.
  assert.deepEqual(restriction([act("ban", { channel: "chat:b" })], "chat:a", now), {
    banned: false,
    timeoutUntil: 0,
  });
  assert.deepEqual(restriction([act("timeout", { until_ms: 900 })], "chat:a", now), {
    banned: false,
    timeoutUntil: 0,
  });
  // Only the latest time-out counts, even when it is shorter than an older one.
  const shorter = [act("timeout", { until_ms: 900 }), act("timeout", { until_ms: 5000 })];
  assert.equal(restriction(shorter, "chat:a", now).timeoutUntil, 0);
});
