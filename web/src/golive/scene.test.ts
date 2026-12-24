import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

/** The server: what it has, and answers that wait while `held`. */
let stored: object;
let refuses: boolean;
let down: boolean;
let held: Promise<void> | undefined;
const sent: string[] = [];

globalThis.fetch = (async (path: string, init?: RequestInit) => {
  // What it has when it is asked, as a slow answer does.
  const now = JSON.stringify(stored);
  const wait = held;
  if (init?.method === "GET") {
    await wait;
    return new Response(now, { status: down ? 503 : 200 });
  }
  assert.equal(path, "/api/channels/alice/commands");
  const { action, value } = JSON.parse(String(init?.body));
  assert.equal(action, "scene");
  sent.push(value);
  await wait;
  if (refuses) return Response.json({ error: "Channel events are unavailable." }, { status: 422 });
  stored = value === "live" ? {} : { ...stored, screen: value };
  return Response.json({});
}) as typeof fetch;

let scene: typeof import("./scene.ts").scene;
/** Every screen shown, one after the other. */
let shown: (string | undefined)[];
let copy = 0;

beforeEach(async () => {
  refuses = false;
  down = false;
  held = undefined;
  stored = {};
  sent.length = 0;
  shown = [];
  // Each test has a page of its own.
  ({ scene } = await import(`./scene.ts?${++copy}`));
  scene.subscribe(() => shown.push(scene.get().screen));
});

/** Makes the server's answers wait until the returned function is called. */
function hold(): () => void {
  let answer = () => {};
  held = new Promise((resolve) => {
    answer = resolve;
  });
  return () => {
    held = undefined;
    answer();
  };
}

test("a pick shows at once, and the server adds the title it keeps", async () => {
  stored = { title: "Back at nine" };
  const picked = scene.choose("alice", "brb");
  assert.deepEqual(scene.get(), { screen: "brb" });
  await picked;
  assert.deepEqual(scene.get(), { screen: "brb", title: "Back at nine" });
  assert.deepEqual(sent, ["brb"]);
});

test("a pick the server refuses stays until another control changes the scene", async () => {
  await scene.refresh();
  refuses = true;
  await assert.rejects(scene.choose("alice", "brb"), /unavailable/);
  await scene.refresh();
  assert.deepEqual(scene.get(), { screen: "brb" });
  stored = { screen: "ending" };
  await scene.refresh();
  assert.deepEqual(scene.get(), { screen: "ending" });
});

test("a refused pick stays when the server has not said since what its scene is", async () => {
  down = true;
  await scene.choose("alice", "live");
  refuses = true;
  await assert.rejects(scene.choose("alice", "brb"), /unavailable/);
  down = false;
  await scene.refresh();
  await scene.refresh();
  assert.deepEqual(scene.get(), { screen: "brb" });
  stored = { screen: "ending" };
  await scene.refresh();
  assert.deepEqual(scene.get(), { screen: "ending" });
});

test("a reading from before a pick, or during it, does not undo it", async () => {
  const answer = hold();
  const before = scene.refresh();
  const picked = scene.choose("alice", "brb");
  const during = scene.refresh();
  answer();
  await Promise.all([before, picked, during]);
  assert.deepEqual(shown, ["brb", "brb"]);
});

test("quick picks reach the server in their order, without those overtaken on the way", async () => {
  const answer = hold();
  const picks = [scene.choose("alice", "live")];
  await new Promise((resolve) => setTimeout(resolve));
  picks.push(scene.choose("alice", "ending"), scene.choose("alice", "brb"));
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(sent, ["live"]);
  answer();
  await Promise.all(picks);
  assert.deepEqual(sent, ["live", "brb"]);
  assert.deepEqual(stored, { screen: "brb" });
  assert.deepEqual(shown, [undefined, "ending", "brb", "brb"]);
});

test("the scene is known only once the server has answered or one was picked", async () => {
  down = true;
  await scene.refresh();
  assert.equal(scene.sure(), false);
  down = false;
  await scene.refresh();
  assert.equal(scene.sure(), true);
});
