import assert from "node:assert/strict";
import test from "node:test";
import { alertLimit, alertQueue } from "./alert-queue.ts";
import { defaultAlerts, newVariant, pickAlert } from "./alert-settings.ts";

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

test("settings switch a type off, set its duration and fill its message", () => {
  const shown: [string, number][] = [];
  const settings = structuredClone(defaultAlerts);
  settings.follow.enabled = false;
  settings.raid = { ...settings.raid, seconds: 9, message: "{name} brings {amount}!" };
  settings.redemption.message = "Thanks {name}";
  settings.poll = { ...settings.poll, enabled: true, seconds: 3 };
  settings.goal = {
    ...settings.goal,
    enabled: true,
    seconds: 99,
    message: "{amount} and counting",
  };
  const receive = alertQueue(
    5,
    (text, _, seconds) => shown.push([text, seconds]),
    () => settings,
  );
  receive({ type: "follow", id: "a", at: 1, value: "River" });
  receive({ type: "raid.in", id: "b", at: 2, name: "{amount}", amount: "7" });
  receive({ type: "redemption", id: "c", at: 3, value: "Sol redeemed Hydrate" });
  receive({ type: "poll.result", id: "d", at: 4, name: "Jazz", amount: "1" });
  receive({ type: "goal.reached", id: "e", at: 5, value: "100" });
  assert.deepEqual(shown, [
    ["{amount} brings 7!", 9],
    ["Thanks Sol", 6],
    ["Jazz won the poll with 1 vote", 3],
    ["100 and counting", 99],
  ]);
});

test("poll results and goals stay off until the streamer switches them on", () => {
  const shown: string[] = [];
  const receive = alertQueue(2, (text) => shown.push(text));
  receive({ type: "poll.result", id: "p", at: 1, name: "Jazz", amount: "3" });
  receive({ type: "goal.reached", id: "g", at: 2, value: "10" });
  receive({ type: "redemption", id: "r", at: 3, value: "Sol redeemed Hydrate" });
  assert.deepEqual(shown, ["Sol redeemed Hydrate"]);
});

test("an alert carries its type's image and sound", () => {
  const shown: string[] = [];
  const settings = structuredClone(defaultAlerts);
  settings.clip = { ...settings.clip, image_url: "/i.png", sound_url: "/s.mp3", volume: 30 };
  const receive = alertQueue(
    2,
    (_, __, ___, s) => shown.push(`${s.image_url} ${s.sound_url} ${s.volume}`),
    () => settings,
  );
  receive({ type: "clip", id: "a", at: 1 });
  receive({ type: "follow", id: "b", at: 2 });
  assert.deepEqual(shown, ["/i.png /s.mp3 30", "undefined undefined 100"]);
});

test("variants match by amount, in order, and the standard alert is the fallback", () => {
  const big = { ...newVariant(), message: "big", min_amount: 50 };
  const off = { ...newVariant(), message: "off", enabled: false };
  const any = { ...newVariant(), message: "any", min_amount: 10 };
  const setting = { ...defaultAlerts.raid, message: "standard", variants: [off, big, any] };
  const picked = (amount: string) => pickAlert(setting, amount).message;
  assert.deepEqual(["", "9", "10", "49", "50", "1000"].map(picked), [
    "standard",
    "standard",
    "any",
    "any",
    "big",
    "big",
  ]);
});

test("Randomize picks among the matching variants by weight", () => {
  const rare = { ...newVariant(), message: "rare" };
  const common = { ...newVariant(), message: "common", weight: 3 };
  const tooBig = { ...newVariant(), message: "big", min_amount: 99, weight: 100 };
  const setting = { ...defaultAlerts.raid, randomize: true, variants: [rare, common, tooBig] };
  const picked = (roll: number) => pickAlert(setting, "5", () => roll).message;
  assert.deepEqual([0, 0.24, 0.25, 0.99].map(picked), ["rare", "rare", "common", "common"]);
});

test("a redemption's cost picks its variant and fills its message", () => {
  const shown: [string, number][] = [];
  const settings = structuredClone(defaultAlerts);
  settings.redemption.variants = [
    { ...newVariant(), message: "{name} spent {amount}", min_amount: 500, seconds: 20 },
  ];
  const receive = alertQueue(
    5,
    (text, _, seconds) => shown.push([text, seconds]),
    () => settings,
  );
  const value = "Sol redeemed Hydrate";
  receive({ type: "redemption", id: "a", at: 1, value, amount: "100" });
  receive({ type: "redemption", id: "b", at: 2, value, amount: "500" });
  assert.deepEqual(shown, [
    [value, 6],
    ["Sol spent 500", 20],
  ]);
});
