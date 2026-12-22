import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CARDS,
  type CardId,
  cardState,
  cardValues,
  changes,
  DEFAULTS,
  FOLLOWERS_OFF,
  fromRules,
  matchingPreset,
  mergeRules,
  PRESETS,
  plan,
  SETTINGS,
  sameList,
  summary,
  type Values,
} from "./moderation-settings.ts";

const cards = Object.keys(CARDS) as CardId[];

test("each setting is on exactly one card", () => {
  const keys = SETTINGS.flatMap((s) => s.keys);
  assert.deepEqual([...keys].sort(), Object.keys(DEFAULTS).sort());
});

test("a channel nobody has touched is Default on every card", () => {
  // As the chat service answers with no rules saved, no modes set and no raid setting stored.
  const untouched: Partial<Values> = {
    ...fromRules({}).values,
    followers: FOLLOWERS_OFF,
    slow: 0,
    emoteOnly: false,
    holdLinks: false,
    delay: 0,
    raidAccept: "all",
  };
  assert.deepEqual(untouched, DEFAULTS);
  for (const card of cards) assert.equal(cardState(card, untouched), "Default");
  assert.equal(matchingPreset(untouched), "default");
  // The empty rules the old form saved read the same.
  const saved = mergeRules({}, {}, {});
  assert.equal(saved.raid_seconds, 600);
  assert.deepEqual(fromRules(saved).values, fromRules({}).values);
});

test("values that do nothing do not make a card Custom", () => {
  const values = { ...DEFAULTS, rateMax: 50, verifiedDays: 30 };
  assert.equal(cardState("filtering", values), "Default");
  assert.equal(cardState("who", values), "Default");
  assert.equal(cardState("who", { ...values, verified: "new" }), "Custom");
  assert.equal(cardState("filtering", { ...values, rate: "delete" }), "Custom");
  assert.equal(cardState("who", {}), undefined);
});

test("presets are matched by their values", () => {
  for (const id of ["relaxed", "default", "strict"] as const) {
    assert.equal(matchingPreset(PRESETS[id].values), id);
  }
  assert.equal(matchingPreset({ ...DEFAULTS, slow: 30 }), undefined);
});

test("no preset turns on emote-only chat or changes a list", () => {
  const saved = { terms: ["free coins"], permitted: ["moon shot"] };
  for (const { values } of Object.values(PRESETS)) {
    assert.equal(values.emoteOnly, false);
    for (const step of plan(DEFAULTS, values)) {
      if (step.kind !== "rules") continue;
      assert.deepEqual(step.lists, {});
      const rules = mergeRules(saved, step.patch, step.lists);
      assert.deepEqual([rules.terms, rules.permitted], [saved.terms, saved.permitted]);
    }
  }
});

test("only what differs is sent, one call for the rules and one for each mode", () => {
  assert.deepEqual(plan(DEFAULTS, DEFAULTS), []);
  const steps = plan(DEFAULTS, PRESETS.strict.values);
  assert.deepEqual(
    steps.map((step) => (step.kind === "mode" ? step.method : step.kind)),
    ["rules", "followers", "slow", "delay", "raids"],
  );
  assert.deepEqual(steps[1], {
    kind: "mode",
    labels: ["Followers-only"],
    method: "followers",
    args: { on: true, seconds: 600 },
  });
  assert.equal(
    steps.flatMap((s) => s.labels).length,
    changes(DEFAULTS, PRESETS.strict.values).length,
  );
});

test("a moderator, who reads no rules, changes only the chat modes", () => {
  const modes = { followers: FOLLOWERS_OFF, slow: 0, emoteOnly: false, holdLinks: true, delay: 0 };
  assert.deepEqual(
    plan(modes, PRESETS.strict.values).map((step) => step.kind),
    ["mode", "mode", "mode", "mode"],
  );
  assert.equal(cardState("filtering", modes), "Custom");
  assert.equal(cardState("protection", modes), "Default");
});

test("during raid mode, followers-only and slow mode are sent even when they read right", () => {
  const raided = { ...DEFAULTS, followers: 0, slow: 10 };
  const steps = plan(raided, cardValues("who", { ...DEFAULTS, slow: 10 }), {}, [
    "followers",
    "slow",
  ]);
  assert.deepEqual(
    steps.map((step) => step.labels),
    [["Followers-only"], ["Slow mode"]],
  );
});

test("lists are saved as their lines, and only when named", () => {
  assert.equal(sameList("a\nb", " a \n\nb\n"), true);
  const [step] = plan(DEFAULTS, {}, { terms: "free coins\n\n spam " });
  assert.equal(step.kind, "rules");
  if (step.kind !== "rules") return;
  assert.deepEqual(step.labels, ["Blocked words and phrases"]);
  const rules = mergeRules({ permitted: ["ok"], blocked: "hold" }, step.patch, step.lists);
  assert.deepEqual(rules.terms, ["free coins", "spam"]);
  assert.deepEqual(rules.permitted, ["ok"]);
  assert.equal(rules.blocked, "hold");
});

test("each card has a one-line summary", () => {
  assert.equal(summary("who", DEFAULTS), "Anyone signed in can chat, as often as the site allows.");
  assert.equal(
    summary("who", PRESETS.strict.values),
    "Followers of 10 minutes, confirmed email under 7 days old, slow mode 10 s.",
  );
  assert.equal(summary("filtering", DEFAULTS), "No channel filters are on.");
  assert.equal(
    summary("filtering", PRESETS.relaxed.values),
    "Blocked terms logged only, links logged only.",
  );
  assert.equal(
    summary("protection", PRESETS.strict.values),
    "Raid mode above 20 new chatters a minute, chat delay 4 s, raids only from channels you follow.",
  );
});
