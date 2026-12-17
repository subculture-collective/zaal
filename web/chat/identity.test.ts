import assert from "node:assert/strict";
import { test } from "node:test";
import { BADGES } from "./identity.ts";
import { emptyLog, type Message, reduceLog } from "./message-log.ts";
import { replayLine } from "./replay.ts";

test("live chat, overlay and replay retain the bot badge and rule", () => {
  const message: Message = {
    id: "m1",
    user_id: "bot-zaal",
    user: "zaal",
    text: "hello",
    received_at_ms: 1,
    color: "teal",
    badges: ["bot"],
    rule_id: "r1",
  };
  const live = reduceLog(emptyLog(), { type: "batch", messages: [message], dropped: 0 }, false);
  for (const line of [...live.lines, replayLine(message, 0)]) {
    assert.equal(line.user, "zaal");
    assert.equal(line.rule_id, "r1");
    assert.deepEqual(
      line.badges.map((badge) => BADGES[badge].label),
      ["Bot"],
    );
    assert.ok(BADGES.bot.path);
  }
});
