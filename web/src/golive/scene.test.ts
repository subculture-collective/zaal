import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { scene } from "./scene.ts";

/** The server: what it has, and answers that wait while `held`. */
let stored: object;
let refuses: boolean;
let held: Promise<void> | undefined;
const sent: unknown[] = [];

globalThis.fetch = (async (path: string, init?: RequestInit) => {
  // What it has when it is asked, as a slow answer does.
  const now = JSON.stringify(stored);
  await held;
  if (init?.method === "GET") return new Response(now);
  sent.push([path, JSON.parse(String(init?.body))]);
  if (refuses) return Response.json({ error: "Channel events are unavailable." }, { status: 422 });
  const { value } = JSON.parse(String(init?.body));
  stored = value === "live" ? {} : { ...stored, screen: value };
  return Response.json({});
}) as typeof fetch;

beforeEach(async () => {
  refuses = false;
  held = undefined;
  stored = {};
  await scene.choose("alice", "live");
  sent.length = 0;
});

test("a pick shows at once, and the server adds the title it keeps", async () => {
  stored = { title: "Back at nine" };
  const picked = scene.choose("alice", "brb");
  assert.deepEqual(scene.get(), { screen: "brb" });
  await picked;
  assert.deepEqual(scene.get(), { screen: "brb", title: "Back at nine" });
  assert.deepEqual(sent, [["/api/channels/alice/commands", { action: "scene", value: "brb" }]]);
});

test("a pick the server refuses stays until another control changes the scene", async () => {
  refuses = true;
  await assert.rejects(scene.choose("alice", "brb"), /unavailable/);
  await scene.refresh();
  assert.deepEqual(scene.get(), { screen: "brb" });
  stored = { screen: "ending" };
  await scene.refresh();
  assert.deepEqual(scene.get(), { screen: "ending" });
});

test("an answer from before a pick does not undo it", async () => {
  stored = { screen: "ending" };
  let answer = () => {};
  held = new Promise((resolve) => {
    answer = resolve;
  });
  const reading = scene.refresh();
  const picked = scene.choose("alice", "brb");
  answer();
  await reading;
  assert.equal(scene.get().screen, "brb");
  await picked;
  assert.equal(scene.get().screen, "brb");
});
