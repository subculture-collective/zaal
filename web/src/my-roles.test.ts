import assert from "node:assert/strict";
import { test } from "node:test";
import { type Helped, helpedAddress, helpedLabel, moderates } from "./my-roles.ts";

const grant = (role: "moderator" | "vip" | "helper") => ({
  role,
  changed_at: null,
  can_triage: false,
  can_set_now_playing: false,
  can_curate: false,
});
const channels: Helped[] = [
  { channel: "Bruno", roles: [grant("helper"), grant("vip")] },
  { channel: "carla", roles: [grant("moderator")] },
  { channel: "dora", roles: [grant("vip")] },
];

test("a role to run a channel opens its desk, and VIP alone its page", () => {
  assert.deepEqual(channels.map(helpedAddress), [
    "/desk?channel=bruno",
    "/desk?channel=carla",
    "/@dora",
  ]);
  assert.equal(helpedLabel(channels[0]), "Bruno · Deck helper, VIP");
});

test("only a deck helper who does not moderate is kept to the deck", () => {
  assert.equal(moderates(channels, "bruno", "viewer"), false);
  assert.equal(moderates(channels, "carla", "viewer"), true);
  assert.equal(moderates(channels, "bruno", "moderator"), true);
  assert.equal(moderates(channels, "bruno", "admin"), true);
  // A channel not in the list is left to the server.
  assert.equal(moderates(channels, "erin", "viewer"), true);
});
