import assert from "node:assert/strict";
import { test } from "node:test";
import { mentionsOf, newMentions, titleWithCount } from "./mentions.ts";

let ordinal = 0;
const line = (text: string, extra: Record<string, unknown> = {}) => ({
  id: `m${ordinal}`,
  user: "bob",
  text,
  ordinal: ordinal++,
  ...extra,
});

test("mentions and replies are listed, and nothing else", () => {
  const reply = { id: "x", user: "Alice", text: "hi" };
  const lines = [
    line("hello"),
    line("@alice look"),
    line("yes", { reply }),
    line("@alice", { user: "alice" }),
    line("@alice", { pending: true }),
    line("@alice", { gap: true }),
    line("@alice", { deleted: true }),
    line("@carol"),
  ];
  assert.deepEqual(
    mentionsOf(lines, "alice").map((l) => l.text),
    ["@alice look", "yes"],
  );
});

test("a guest has no mentions", () => {
  assert.deepEqual(mentionsOf([line("@alice")], null), []);
});

test("highlight words are not mentions", () => {
  assert.deepEqual(mentionsOf([line("zaal is great")], "alice"), []);
});

test("only lines after the last one seen are new, whatever their place in the log", () => {
  const old = line("@alice before");
  const seen = old.ordinal;
  // Lines are in server order, so a late arrival can sit before one seen already.
  const late = line("@alice late");
  const lines = [late, old, line("nothing"), line("@alice now")];
  const { mentions, last } = newMentions(lines, seen, "alice");
  assert.deepEqual(
    mentions.map((l) => l.text),
    ["@alice late", "@alice now"],
  );
  assert.equal(last, lines[3].ordinal);
  assert.deepEqual(newMentions(lines, last, "alice"), { mentions: [], last });
});

test("the title gets a count in front, once", () => {
  assert.equal(titleWithCount("Zaal chat", 2), "(2) Zaal chat");
  assert.equal(titleWithCount("(2) Zaal chat", 3), "(3) Zaal chat");
  assert.equal(titleWithCount("(3) Zaal chat", 0), "Zaal chat");
  assert.equal(titleWithCount("Zaal chat", 0), "Zaal chat");
});
