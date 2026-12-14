import assert from "node:assert/strict";
import { test } from "node:test";
import { FOLLOWED_STEP, followedOrder, followedView, railChannels } from "./followed-rows.ts";
import { type Followed, followedOf } from "./follows.ts";

const channel = (name: string, rest: Partial<Followed> = {}): Followed =>
  followedOf({ name, broadcast: `${name.toLowerCase()}.hang`, ...rest });
const live = (name: string, viewers: number) => channel(name, { live: true, viewers });
const names = (channels: Followed[]) => channels.map((c) => c.name);

/** `n` channels named `<prefix>01`, `<prefix>02`, ... */
function many(prefix: string, n: number, make: (name: string, i: number) => Followed) {
  return Array.from({ length: n }, (_, i) => make(`${prefix}${String(i + 1).padStart(2, "0")}`, i));
}

test("live channels come first by viewers, then offline channels by name", () => {
  const order = followedOrder([
    channel("zed"),
    live("Low", 2),
    channel("Amy", { last_live_at: "2026-12-01T10:00:00Z" }),
    live("High", 9),
  ]);
  assert.deepEqual(names(order), ["High", "Low", "Amy", "zed"]);
});

test("equal viewers and equal names keep a fixed order", () => {
  const a = live("Same", 4);
  const b = { ...live("same", 4), broadcast: "other.hang" };
  assert.deepEqual(followedOrder([b, a]), followedOrder([a, b]));
  assert.deepEqual(names(followedOrder([live("Bea", 4), live("Abe", 4)])), ["Abe", "Bea"]);
});

test("the first view lists up to 10 live channels and offers Show more for the rest", () => {
  const channels = [
    ...many("L", 12, (name, i) => live(name, 100 - i)),
    ...many("O", 3, (name) => channel(name)),
  ];
  const view = followedView(channels, 0);
  assert.equal(view.rows.length, FOLLOWED_STEP);
  assert.ok(view.rows.every((row) => row.live));
  assert.equal(view.live, 12);
  assert.equal(view.canMore, true);
  assert.equal(view.canLess, false);
});

test("with fewer than 10 live channels the offline ones wait behind Show more", () => {
  const view = followedView([live("A", 3), channel("B"), channel("C")], 0);
  assert.deepEqual(names(view.rows), ["A"]);
  assert.equal(view.canMore, true);
});

test("each Show more adds the next 10 rows, offline channels after the live ones", () => {
  const channels = [
    ...many("L", 12, (name, i) => live(name, 100 - i)),
    ...many("O", 25, (name) => channel(name)),
  ];
  const once = followedView(channels, 1);
  assert.equal(once.rows.length, 20);
  assert.deepEqual(names(once.rows.slice(10, 12)), ["L11", "L12"]);
  assert.equal(once.rows[12].live, false);
  assert.equal(once.canMore, true);
  assert.equal(once.canLess, true);

  const twice = followedView(channels, 2);
  assert.equal(twice.rows.length, 30);
  const thrice = followedView(channels, 3);
  assert.equal(thrice.rows.length, 37);
  assert.equal(thrice.canMore, false);
  assert.equal(thrice.canLess, true);
});

test("Show more is offered only while there is more to show", () => {
  const exact = many("L", 10, (name, i) => live(name, 50 - i));
  assert.equal(followedView(exact, 0).canMore, false);
  assert.equal(followedView([], 0).canMore, false);
  assert.equal(followedView([], 0).canLess, false);
  // Pressed more often than there are rows: everything, and no Show more.
  const all = followedView([live("A", 1), channel("B")], 5);
  assert.deepEqual(names(all.rows), ["A", "B"]);
  assert.equal(all.canMore, false);
});

test("Show less returns to the first view", () => {
  const channels = [
    ...many("L", 4, (name, i) => live(name, 9 - i)),
    ...many("O", 15, (name) => channel(name)),
  ];
  assert.equal(followedView(channels, 0).rows.length, 4);
  assert.equal(followedView(channels, 2).canLess, true);
  assert.equal(followedView(channels, -1).rows.length, 4);
});

test("the collapsed rail keeps up to 10 live channels and no offline ones", () => {
  const channels = [...many("L", 14, (name, i) => live(name, 100 - i)), channel("Off")];
  const rail = railChannels(channels);
  assert.equal(rail.length, 10);
  assert.ok(rail.every((row) => row.live));
  assert.deepEqual(railChannels([channel("Off")]), []);
});
