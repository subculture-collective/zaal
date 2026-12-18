import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMANDS, commandsFor, DEFAULT_TIMEOUT_SECONDS, parseCommand } from "./commands.ts";

const mod = (text: string) => parseCommand(text, true);

test("text that is not / and a word at the start is a message", () => {
  for (const text of ["hi", "/r/zaal is good", "/ hi", "a /ban bob", "//ban", "/2"]) {
    assert.equal(parseCommand(text, true), null, text);
  }
});

test("moderators' commands become their calls, names without the @", () => {
  assert.deepEqual(mod("/timeout bob"), {
    kind: "user",
    method: "timeout",
    name: "bob",
    seconds: DEFAULT_TIMEOUT_SECONDS,
  });
  assert.deepEqual(mod(" /TIMEOUT @bob 30 "), {
    kind: "user",
    method: "timeout",
    name: "bob",
    seconds: 30,
  });
  assert.deepEqual(mod("/ban @Bob"), { kind: "user", method: "ban", name: "Bob" });
  assert.deepEqual(mod("/unban bob"), { kind: "user", method: "unban", name: "bob" });
  assert.deepEqual(mod("/slow 30"), { kind: "slow", seconds: 30 });
  assert.deepEqual(mod("/slow Off"), { kind: "slow", seconds: 0 });
  assert.deepEqual(mod("/links on"), { kind: "links", hold: true });
  assert.deepEqual(mod("/links off"), { kind: "links", hold: false });
  assert.deepEqual(mod("/followers"), { kind: "followers", on: true, seconds: 0 });
  assert.deepEqual(mod("/followers 10m"), { kind: "followers", on: true, seconds: 600 });
  assert.deepEqual(mod("/followers 3mo"), { kind: "followers", on: true, seconds: 7_776_000 });
  assert.deepEqual(mod("/followers OFF"), { kind: "followers", on: false, seconds: 0 });
  assert.deepEqual(mod("/emoteonly"), { kind: "emoteonly", on: true });
  assert.deepEqual(mod("/EmoteOnlyOff"), { kind: "emoteonly", on: false });
  assert.deepEqual(mod("/clear"), { kind: "clear" });
});

test("a command used wrongly says how to use it", () => {
  for (const text of ["/timeout", "/timeout bob soon", "/timeout bob 0", "/timeout a b c"]) {
    assert.deepEqual(mod(text), { kind: "error", text: "Use it as /timeout <name> [seconds]" });
  }
  assert.deepEqual(mod("/ban"), { kind: "error", text: "Use it as /ban <name>" });
  assert.deepEqual(mod("/slow"), { kind: "error", text: "Use it as /slow <seconds>|off" });
  assert.deepEqual(mod("/slow fast"), { kind: "error", text: "Use it as /slow <seconds>|off" });
  assert.deepEqual(mod("/links maybe"), { kind: "error", text: "Use it as /links on|off" });
  for (const text of ["/followers soon", "/followers 1h 2h"]) {
    assert.deepEqual(mod(text), {
      kind: "error",
      text: "Use it as /followers [10m|1h|1d|1w|1mo]|off",
    });
  }
  assert.deepEqual(mod("/emoteonly please"), { kind: "error", text: "Use it as /emoteonly" });
  assert.deepEqual(mod("/followers 91d"), {
    kind: "error",
    text: "Followers-only chat asks for 3 months at most.",
  });
  assert.deepEqual(mod("/clear all"), { kind: "error", text: "Use it as /clear" });
});

test("an unknown command, or a moderator's from a viewer, is refused", () => {
  assert.deepEqual(parseCommand("/shrug", false), {
    kind: "error",
    text: "/shrug is not a command. Type /help for the list.",
  });
  assert.deepEqual(parseCommand("/ban bob", false), {
    kind: "error",
    text: "Only moderators can use /ban.",
  });
});

test("/help lists the commands the viewer may use", () => {
  assert.deepEqual(parseCommand("/help", false), { kind: "help", commands: commandsFor(false) });
  assert.deepEqual(
    commandsFor(false).map((command) => command.name),
    ["help"],
  );
  assert.equal(commandsFor(true).length, COMMANDS.length);
});

test("predict passes through chat admission only for moderators with arguments", () => {
  const line = "/predict 60 200 Who wins? | Alice | Bob";
  assert.equal(mod(line), null);
  assert.equal(parseCommand(line, false)?.kind, "error");
  assert.equal(mod("/predict")?.kind, "error");
});

test("/poll parses an optional extra vote price and refuses viewers", () => {
  assert.deepEqual(mod("/poll 60 25 | Next game? | A | B"), {
    kind: "poll",
    poll: { seconds: 60, cost: 25, question: "Next game?", choices: ["A", "B"] },
  });
  assert.equal(parseCommand("/poll 60 | Next? | A | B", false)?.kind, "error");
  for (const text of ["/poll 1 | Q | A | B", "/poll 10 | Q | A", "/poll 10 -2 | Q | A | B"])
    assert.equal(mod(text)?.kind, "error");
});
