import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { invalidateViewer, loadViewer, readViewer, sessionChanged, watchViewer } from "./viewer.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("loadViewer returns the account from /api/me", async () => {
  let asked = "";
  globalThis.fetch = (async (path: string) => {
    asked = path;
    return Response.json({ name: "alice", role: "viewer" });
  }) as typeof fetch;
  assert.deepEqual(await loadViewer(), { name: "alice", role: "viewer" });
  assert.equal(asked, "/api/me");
});

test("loadViewer returns null when signed out or unreachable", async () => {
  globalThis.fetch = (async () => Response.json({ error: "no" }, { status: 401 })) as typeof fetch;
  assert.equal(await loadViewer(), null);
  globalThis.fetch = (async () => {
    throw new TypeError("network");
  }) as typeof fetch;
  assert.equal(await loadViewer(), null);
});

test("overlapping account and menu reads share one request, with no settled cache", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ name: "alice" });
  };
  const [account, menu] = await Promise.all([readViewer(), loadViewer()]);
  assert.deepEqual(account, menu);
  assert.equal(calls, 1);
  await loadViewer();
  assert.equal(calls, 2);
});

test("session changes discard old replies without disturbing newer reads", async () => {
  const events = new EventTarget();
  events.addEventListener(sessionChanged, invalidateViewer);
  const replies: ((response: Response) => void)[] = [];
  globalThis.fetch = () => new Promise<Response>((resolve) => replies.push(resolve));
  const seen: (string | null)[] = [];
  const stop = watchViewer((user) => seen.push(user?.name ?? null), events);
  const first = loadViewer();
  events.dispatchEvent(new Event(sessionChanged));
  const second = loadViewer();
  events.dispatchEvent(new Event(sessionChanged));
  assert.equal(replies.length, 3);
  replies[1](Response.json({ name: "bob" }));
  await second;
  const latest = loadViewer();
  assert.equal(replies.length, 3);
  replies[2](Response.json({ name: "carol" }));
  await latest;
  replies[0](Response.json({ name: "alice" }));
  await first;
  assert.deepEqual(seen, [null, null, "carol"]);
  stop();
  events.dispatchEvent(new Event(sessionChanged));
  assert.equal(replies.length, 3);
});
