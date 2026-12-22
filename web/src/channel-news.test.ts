import assert from "node:assert/strict";
import test from "node:test";
import type { ChannelEvent } from "./channel-events.ts";
import { entries } from "./channel-news.ts";

const event = (type: ChannelEvent["type"], value?: string): ChannelEvent => ({
  id: type,
  at: 1,
  type,
  value,
});
const list = [
  event("follow"),
  event("raid.in", JSON.stringify({ from: "Bo", to: "Alice", viewers: 4 })),
  event("redemption", "Cy redeemed Hydrate"),
  event("appeal", "River"),
];

test("each entry says what happened and links to its section", () => {
  assert.deepEqual(
    entries(list).map(({ text, href }) => [text, href]),
    [
      ["A hidden follower followed", "/desk#live"],
      ["Raid from Bo with 4 viewers", "/desk#raids"],
      ["Cy redeemed Hydrate", "/desk#points"],
      ["River appealed a chat ban", "/desk#review"],
    ],
  );
});
