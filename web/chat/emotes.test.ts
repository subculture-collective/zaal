import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { loadEmotes, sameEmotes, watchEmotes } from "./emotes.ts";

const wave = { code: "Wave", url: "/api/emotes/alice/Wave-0.png", width: 32, height: 32 };

test("reads the emotes of the channel the chat belongs to, by code", async () => {
  const asked: string[] = [];
  const emotes = await loadEmotes("chat:alice.hang", async (path) => {
    asked.push(path);
    return Response.json({ emotes: [wave] });
  });
  assert.deepEqual(asked, ["/api/channels/alice/emotes"]);
  assert.deepEqual([...emotes], [["Wave", wave]]);
});

test("a chat with no streamer's channel has no emotes", async () => {
  const missing = async () => Response.json({ error: "no such channel" }, { status: 404 });
  assert.equal((await loadEmotes("chat:nobody.hang", missing)).size, 0);
  const never = async () => assert.fail("asked");
  assert.equal((await loadEmotes("chat:test-1.hang", never)).size, 0);
});

test("a list that cannot be read is an error, not an empty one", async () => {
  const down = async () => new Response("", { status: 503 });
  await assert.rejects(loadEmotes("chat:alice.hang", down));
});

test("the same codes with the same images are the same emotes", () => {
  const a = new Map([["Wave", wave]]);
  assert.equal(sameEmotes(a, new Map([["Wave", { ...wave }]])), true);
  assert.equal(
    sameEmotes(a, new Map([["Wave", { ...wave, url: "/api/emotes/alice/Wave-1.png" }]])),
    false,
  );
  assert.equal(sameEmotes(a, new Map()), false);
});

test("an open chat reads its emotes again each minute and hears only of changes", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const lists: unknown[][] = [[wave], [wave], [], []];
    let reads = 0;
    const get = async () => {
      const list = lists[Math.min(reads++, lists.length - 1)];
      return reads === 3 ? new Response("", { status: 500 }) : Response.json({ emotes: list });
    };
    const given: number[] = [];
    const stop = watchEmotes("chat:alice.hang", (emotes) => given.push(emotes.size), { get });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();
    assert.deepEqual(given, [1]);
    mock.timers.tick(60_000); // the same list: nothing to say
    await settle();
    assert.deepEqual(given, [1]);
    mock.timers.tick(60_000); // the service fails: keep what is shown
    await settle();
    assert.deepEqual(given, [1]);
    mock.timers.tick(60_000); // the emote was removed
    await settle();
    assert.deepEqual(given, [1, 0]);
    assert.equal(reads, 4);
    stop();
    mock.timers.tick(60_000);
    await settle();
    assert.equal(reads, 4);
  } finally {
    mock.timers.reset();
  }
});
