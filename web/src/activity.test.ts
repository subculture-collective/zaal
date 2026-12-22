import assert from "node:assert/strict";
import test from "node:test";
import {
  collapseLive,
  type Feed,
  historyPath,
  merge,
  pageSize,
  readHidden,
  saveHidden,
  visible,
  withNewest,
  withOlder,
  wording,
} from "./activity.ts";
import type { ChannelEvent } from "./channel-events.ts";

const event = (at: number, type: ChannelEvent["type"] = "follow", value = ""): ChannelEvent => ({
  id: `${type}-${at}`,
  at,
  type,
  value,
});
const ats = (rows: ChannelEvent[]) => rows.map((row) => row.at);
const hour = 3_600_000_000;
/** A history page: newest first, `from` down to `from - length + 1`. */
const page = (from: number, length = pageSize) => Array.from({ length }, (_, i) => event(from - i));

test("history asks only for the types the feed lists", () => {
  const query = new URL(historyPath(7), "http://zaal.test").searchParams;
  assert.equal(query.get("before"), "7");
  assert.ok(query.getAll("type").includes("raid.in"));
  assert.ok(!query.getAll("type").includes("deck.changed"));
});

test("live and history rows merge by id, newest first, without invalidations or votes", () => {
  const rows = merge(
    [event(3), event(1)],
    [event(3), event(2, "deck.changed"), event(4, "poll"), event(5, "poll", "Which?")],
  );
  assert.deepEqual(ats(rows), [5, 3, 1]);
});

test("the newest page keeps history already loaded when they meet, and drops it across a gap", () => {
  const first = withNewest({ rows: [] }, page(100));
  assert.equal(first.more, true);
  const older = withOlder(first, 51, page(50, 10));
  assert.equal(older.rows.length, 60);
  assert.equal(older.more, false);

  // A reconnect after ten new events: nothing is lost, and the end stays the end.
  const met = withNewest(older, page(110));
  assert.equal(met.rows.length, 70);
  assert.equal(met.more, false);

  // After more than a page, what was held no longer joins on, even though one of the missed
  // events has already arrived live.
  const gap = withNewest({ ...met, rows: merge(met.rows, [event(300)]) }, page(300));
  assert.deepEqual([gap.rows.length, gap.more], [pageSize, true]);
});

test("a short history is the end, and keeps a live event that arrived first", () => {
  const feed: Feed = { rows: [event(9, "clip", "abc")] };
  const next = withNewest(feed, page(5, 2));
  assert.deepEqual(ats(next.rows), [9, 5, 4]);
  assert.equal(next.more, false);
});

test("an older page is ignored when the end of the list has moved", () => {
  const feed: Feed = { rows: page(100), more: true };
  assert.equal(withOlder(feed, 7, page(6)), feed);
});

test("history raids are worded as live ones are", () => {
  const raid = event(1, "raid.in", JSON.stringify({ from: "Bo", to: "Al", viewers: 3 }));
  assert.equal(wording(withNewest({ rows: [] }, [raid]).rows[0]), "Raid from Bo with 3 viewers");
});

test("a live stream announced again is listed once, at its first announcement", () => {
  const rows = [
    event(30 * hour, "live"),
    event(5 * hour, "offline"),
    event(2 * hour, "live"),
    event(1 * hour, "follow"),
    event(0, "live"),
  ];
  assert.deepEqual(ats(collapseLive(rows)), [30 * hour, 5 * hour, 1 * hour, 0]);
  // Without an offline, a day later is another stream.
  assert.equal(collapseLive([event(25 * hour, "live"), event(0, "live")]).length, 2);
});

test("hidden categories leave their types out", () => {
  const rows = [event(3, "raid.out", "Raid"), event(2, "live"), event(1)];
  assert.deepEqual(ats(visible(rows, ["raid", "stream"])), [1]);
});

test("rows name a hidden follower", () => {
  assert.equal(wording(event(1)), "A hidden follower followed");
  assert.equal(wording(event(1, "follow", "River")), "River followed");
});

test("the hidden categories are kept for each account", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  saveHidden("alice", ["raid"], storage);
  assert.deepEqual(readHidden("alice", storage), ["raid"]);
  assert.deepEqual(readHidden("bob", storage), []);
  values.set("zaal-activity-hidden:bob", "not json");
  assert.deepEqual(readHidden("bob", storage), []);
});
