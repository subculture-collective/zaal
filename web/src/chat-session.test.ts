import assert from "node:assert/strict";
import { type EventEmitter, once } from "node:events";
import type { AddressInfo } from "node:net";
import { type TestContext, test } from "node:test";
// @ts-expect-error: a package for tests, without types.
import { WebSocketServer } from "ws";
import { askAgainAfter, openSession } from "./chat-session.ts";

test("chat asks again later each time, up to 20 seconds, and viewers do not ask together", () => {
  const range = (failures: number) => [
    askAgainAfter(failures, () => 0),
    askAgainAfter(failures, () => 1),
  ];
  assert.deepEqual(range(1), [2000, 4000]);
  assert.deepEqual(range(2), [4000, 8000]);
  assert.deepEqual(range(50), [10_000, 20_000]);
});

type Socket = EventEmitter & { send(data: string): void; close(code: number, why: string): void };

/** A chat gateway that lets everybody in, or with `refuse` tells everybody that it is full. */
async function gateway(t: TestContext, { ttl = 0, refuse = false } = {}) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const tokens: (string | undefined)[] = [];
  const cut = () => {
    for (const viewer of server.clients) viewer.terminate();
  };
  server.on("connection", (viewer: Socket) => {
    viewer.on("message", (data: Buffer) => {
      const { id, connect } = JSON.parse(String(data));
      if (!connect) return;
      tokens.push(connect.token);
      if (refuse) return viewer.close(4503, "connection limit");
      const expiry = ttl ? { expires: true, ttl } : {};
      viewer.send(JSON.stringify({ id, connect: { client: "c", version: "", ...expiry } }));
    });
  });
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const stop = () => {
    server.close();
    cut();
  };
  t.after(stop);
  return { url, tokens, cut, stop };
}

/** Answers as controld: the gateways of the moment, and an account unless `signedIn` is false. */
function controld(t: TestContext, answer: { gateways: string[]; token?: string }, signedIn = true) {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    if (url.startsWith("/api/chat/gateways")) return Response.json(answer);
    return signedIn
      ? Response.json({ token: "home", name: "ada" })
      : new Response(null, { status: 401 });
  });
  // The shortest wait before a page connects again.
  t.mock.method(Math, "random", () => 0);
  // What a page does after minutes waits in `later` for the test to run it.
  const { setTimeout: real } = globalThis;
  const later: (() => void)[] = [];
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms: number) =>
    ms > 60_000 ? later.push(run) : real(run, ms),
  );
  return { asked, later };
}

/** Opens a page's chat, and returns a wait for its next connection. */
async function open(t: TestContext, home: string) {
  const session = await openSession(home, "chat:a.hang");
  let count = 0;
  session.client.on("connected", () => count++);
  session.client.connect();
  t.after(() => session.client.disconnect());
  let seen = 0;
  const connected = async () => {
    seen++;
    const until = Date.now() + 6000;
    while (count < seen && Date.now() < until) await new Promise((next) => setTimeout(next, 10));
    assert.equal(count, seen, "connections");
  };
  return { ...session, connected };
}

test("without gateways elsewhere, chat connects at home and does not ask again", async (t) => {
  const home = await gateway(t);
  const { asked } = controld(t, { gateways: [] });
  const { connected, name } = await open(t, home.url);
  await connected();
  assert.equal(name, "ada");
  home.cut();
  await connected();
  assert.deepEqual(home.tokens, ["home", "home"]);
  assert.deepEqual(asked, ["/api/chat/token", "/api/chat/gateways?channel=chat%3Aa.hang"]);
});

test("chat goes from a lost gateway to the next, at last home, with the token each takes", async (t) => {
  const [first, second, home] = [await gateway(t), await gateway(t), await gateway(t)];
  controld(t, { gateways: [first.url, second.url], token: "remote" });
  const { connected } = await open(t, home.url);
  await connected();
  first.stop();
  await connected();
  second.stop();
  await connected();
  assert.deepEqual([first.tokens, second.tokens, home.tokens], [["remote"], ["remote"], ["home"]]);
});

test("a gateway that is full sends a guest on at once", async (t) => {
  const [full, home] = [await gateway(t, { refuse: true }), await gateway(t)];
  controld(t, { gateways: [full.url] }, false);
  const { connected, name } = await open(t, home.url);
  const began = Date.now();
  await connected();
  assert.ok(Date.now() - began < 1000);
  assert.equal(name, null);
  assert.deepEqual([full.tokens, home.tokens], [[undefined], [undefined]]);
});

test("a token's renewal takes chat off a gateway that is no longer listed", async (t) => {
  const [gone, next, home] = [await gateway(t, { ttl: 1 }), await gateway(t), await gateway(t)];
  const answer = { gateways: [gone.url], token: "remote" };
  controld(t, answer);
  const { connected } = await open(t, home.url);
  await connected();
  answer.gateways = [next.url];
  answer.token = "newer";
  await connected();
  assert.deepEqual([next.tokens, home.tokens], [["newer"], []]);
});

test("chat asks where to be every few minutes, and goes there", async (t) => {
  const [elsewhere, home] = [await gateway(t), await gateway(t)];
  const answer: { gateways: string[]; token?: string } = {
    gateways: [elsewhere.url],
    token: "remote",
  };
  const { later } = controld(t, answer);
  const { connected } = await open(t, home.url);
  await connected();
  // A moderator now, who connects at home.
  answer.gateways = [];
  answer.token = undefined;
  later.shift()?.();
  await connected();
  assert.deepEqual(home.tokens, ["home"]);
  answer.gateways = [elsewhere.url];
  answer.token = "remote";
  later.shift()?.();
  await connected();
  assert.deepEqual(elsewhere.tokens, ["remote", "remote"]);
});
