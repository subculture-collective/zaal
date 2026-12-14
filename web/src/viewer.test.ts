import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { loadViewer } from "./viewer.ts";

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
