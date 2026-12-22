import assert from "node:assert/strict";
import { test } from "node:test";
import { createFollowStore, type Deps, pendingKey, readKey, undoMs } from "./follow-store.ts";
import { type Followed, followedOf } from "./follows.ts";

const alice = followedOf({ name: "Alice", broadcast: "alice.hang", live: true, viewers: 3 });
const bob = followedOf({
  name: "Bob",
  broadcast: "bob.hang",
  last_live_at: "2026-12-01T10:00:00Z",
});

interface Call {
  method: string;
  url: string;
  body?: string;
}

/** A control plane that follows `list`, and refuses the paths in `refuse`, with a status. */
function setup(
  options: {
    signedIn?: boolean;
    list?: Followed[];
    refuse?: Record<string, number>;
    here?: string;
    /** Opens the sign-in dialog for a Follow; returns false when the page has none. */
    signIn?: (channelName: string) => boolean;
  } = {},
) {
  let signedIn = options.signedIn ?? true;
  let list = options.list ?? [];
  const calls: Call[] = [];
  const memory = new Map<string, string>();
  const left: string[] = [];
  let now = 1_000_000;
  const deps: Deps = {
    fetch: (async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body });
      const json = (status: number, body: unknown = {}) =>
        new Response(status === 204 ? null : JSON.stringify(body), { status });
      if (!signedIn) return json(401, { error: "sign in first" });
      const refused = options.refuse?.[`${method} ${url}`];
      if (refused) return json(refused, { error: "the server says no" });
      if (url === "/api/follows") return json(200, { channels: list });
      const broadcast = `${url.split("/")[3]}.hang`;
      list =
        method === "PUT"
          ? [...list, followedOf({ name: broadcast, broadcast })]
          : list.filter((c) => c.broadcast !== broadcast);
      return json(204);
    }) as unknown as typeof fetch,
    storage: {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => void memory.set(key, value),
      removeItem: (key) => void memory.delete(key),
    },
    now: () => now,
    here: () => options.here ?? "/browse",
    origin: "https://zaal.example",
    go: (path) => void left.push(path),
    signIn: options.signIn,
  };
  const store = createFollowStore(deps);
  return {
    store,
    deps,
    calls,
    memory,
    left,
    signInNow: () => {
      signedIn = true;
    },
    serverList: (next: Followed[]) => {
      list = next;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const names = (store: ReturnType<typeof setup>["store"]) =>
  store.getState().channels.map((c) => c.name);

test("the list is read once for every button that asks", async () => {
  const { store, calls } = setup({ list: [alice] });
  const first = store.subscribe(() => {});
  const second = store.subscribe(() => {});
  await store.refresh();
  assert.equal(store.getState().status, "ready");
  assert.deepEqual(names(store), ["Alice"]);
  // One loop, started by the first listener, and the refresh above; none per button.
  assert.ok(calls.every((c) => c.url === "/api/follows"));
  assert.ok(calls.length <= 2);
  first();
  second();
});

test("asking again at once leaves one loop, not two", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { store, calls } = setup({ list: [alice] });
  const stop = store.subscribe(() => {});
  store.restart();
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(10_000);
  await new Promise(setImmediate);
  assert.equal(calls.length, 3);
  stop();
});

test("a follow shows at once and is sent", async () => {
  const { store, calls } = setup({ list: [alice] });
  await store.refresh();
  const done = store.follow(bob);
  assert.deepEqual(names(store), ["Alice", "Bob"]);
  await done;
  assert.ok(calls.some((c) => c.method === "PUT" && c.url === "/api/channels/bob/follow"));
  assert.equal(store.getState().message, "");
});

test("a refused follow rolls back with a message", async () => {
  const { store } = setup({ list: [alice], refuse: { "PUT /api/channels/bob/follow": 409 } });
  await store.refresh();
  const done = store.follow(bob);
  assert.deepEqual(names(store), ["Alice", "Bob"]);
  await done;
  assert.deepEqual(names(store), ["Alice"]);
  assert.equal(store.getState().message, "Could not follow Bob: the server says no");
});

test("unfollowing asks nothing, offers Undo, and Undo follows again", async () => {
  const { store, calls } = setup({ list: [alice, bob] });
  await store.refresh();
  const done = store.unfollow("alice.hang");
  assert.deepEqual(names(store), ["Bob"]);
  assert.equal(store.getState().undo?.channel.name, "Alice");
  await done;
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url === "/api/channels/alice/follow"));
  await store.undo();
  assert.deepEqual(names(store), ["Alice", "Bob"]);
  assert.equal(store.getState().undo, undefined);
  assert.ok(calls.some((c) => c.method === "PUT" && c.url === "/api/channels/alice/follow"));
});

test("Undo runs out", async () => {
  const { store, calls, advance } = setup({ list: [alice] });
  await store.refresh();
  await store.unfollow("alice.hang");
  advance(undoMs + 1);
  await store.undo();
  assert.deepEqual(names(store), []);
  assert.equal(calls.filter((c) => c.method === "PUT").length, 0);
});

test("a refused unfollow puts the channel back with a message", async () => {
  const { store } = setup({ list: [alice], refuse: { "DELETE /api/channels/alice/follow": 429 } });
  await store.refresh();
  await store.unfollow("alice.hang");
  assert.deepEqual(names(store), ["Alice"]);
  assert.equal(store.getState().undo, undefined);
  assert.match(store.getState().message, /Could not unfollow Alice/);
});

test("changes are sent in order, so an unfollow and its Undo cannot cross", async () => {
  const { store, calls } = setup({ list: [alice] });
  await store.refresh();
  const first = store.unfollow("alice.hang");
  const second = store.undo();
  await Promise.all([first, second]);
  const sent = calls.filter((c) => c.method !== "GET").map((c) => c.method);
  assert.deepEqual(sent, ["DELETE", "PUT"]);
});

test("a list that was on its way when the viewer changed something does not undo it", async () => {
  const { store, serverList } = setup({ list: [alice] });
  await store.refresh();
  serverList([alice]);
  const reading = store.refresh();
  const done = store.follow(bob);
  await reading;
  assert.deepEqual(names(store), ["Alice", "Bob"]);
  await done;
});

test("signed out, Follow keeps the click and goes to sign in", async () => {
  const { store, memory, left } = setup({ signedIn: false, here: "/?broadcast=bob.hang" });
  await store.refresh();
  assert.equal(store.getState().status, "signedOut");
  await store.follow(bob);
  assert.deepEqual(left, ["/account"]);
  const kept = JSON.parse(memory.get(pendingKey) ?? "null");
  assert.equal(kept.broadcast, "bob.hang");
  assert.equal(kept.path, "/?broadcast=bob.hang");
  assert.equal(store.pendingPath(), "/?broadcast=bob.hang");
});

test("signed out, Follow opens the dialog over the page and stays on it", async () => {
  const asked: string[] = [];
  const { store, memory, left } = setup({
    signedIn: false,
    here: "/?broadcast=bob.hang",
    signIn: (name) => {
      asked.push(name);
      return true;
    },
  });
  await store.refresh();
  await store.follow(bob);
  assert.deepEqual(asked, ["Bob"]);
  assert.deepEqual(left, []);
  assert.equal(store.pendingPath(), "/?broadcast=bob.hang");
  assert.equal(JSON.parse(memory.get(pendingKey) ?? "null").broadcast, "bob.hang");
});

test("a page with no dialog still goes to the account page", async () => {
  const { store, left } = setup({ signedIn: false, signIn: () => false });
  await store.refresh();
  await store.follow(bob);
  assert.deepEqual(left, ["/account"]);
});

test("signing in under the dialog carries out the click without leaving the page", async () => {
  const { store, memory, calls, left, signInNow } = setup({
    signedIn: false,
    here: "/?broadcast=bob.hang",
    signIn: () => true,
  });
  const stop = store.subscribe(() => undefined);
  await store.refresh();
  await store.follow(bob);
  // The dialog signs the viewer in and tells the page, which restarts the store.
  signInNow();
  store.restart();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(calls.some((c) => c.method === "PUT" && c.url === "/api/channels/bob/follow"));
  assert.equal(memory.has(pendingKey), false);
  assert.deepEqual(left, []);
  stop();
});

test("closing the dialog without signing in drops the click", async () => {
  const { store, memory, calls } = setup({
    signedIn: false,
    here: "/?broadcast=bob.hang",
    signIn: () => true,
  });
  await store.refresh();
  await store.follow(bob);
  store.forgetPending();
  assert.equal(memory.has(pendingKey), false);
  assert.equal(store.pendingPath(), undefined);
  assert.equal(
    calls.some((c) => c.method === "PUT"),
    false,
  );
});

test("back on the page after signing in, the kept click follows", async () => {
  const { store, memory, calls } = setup({ list: [alice], here: "/?broadcast=bob.hang" });
  memory.set(
    pendingKey,
    JSON.stringify({
      broadcast: "bob.hang",
      name: "bob",
      path: "/?broadcast=bob.hang",
      at: 1_000_000,
    }),
  );
  await store.refresh();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(calls.some((c) => c.method === "PUT" && c.url === "/api/channels/bob/follow"));
  assert.equal(memory.has(pendingKey), false);
});

test("a kept click waits for its own page", async () => {
  const { store, memory, calls } = setup({ list: [alice], here: "/account" });
  memory.set(
    pendingKey,
    JSON.stringify({
      broadcast: "bob.hang",
      name: "bob",
      path: "/?broadcast=bob.hang",
      at: 1_000_000,
    }),
  );
  await store.refresh();
  assert.equal(
    calls.some((c) => c.method === "PUT"),
    false,
  );
  assert.equal(memory.has(pendingKey), true);
});

test("read notifications are kept for the next visit, and junk in storage is ignored", async () => {
  const first = setup({ list: [alice] });
  first.store.markRead(["alice.hang|2026-12-08T10:00:00Z"]);
  first.store.markRead(["alice.hang|2026-12-08T10:00:00Z"]);
  assert.deepEqual(first.store.getState().read, ["alice.hang|2026-12-08T10:00:00Z"]);
  assert.equal(first.memory.get(readKey), '["alice.hang|2026-12-08T10:00:00Z"]');
  const next = setup();
  next.memory.set(readKey, '["a", 5, null]');
  assert.deepEqual(createFollowStore({ ...next.deps }).getState().read, ["a"]);
  next.memory.set(readKey, "not json");
  assert.deepEqual(createFollowStore({ ...next.deps }).getState().read, []);
});

test("following a channel that is live counts as having seen it", async () => {
  const live = followedOf({
    name: "Bob",
    broadcast: "bob.hang",
    live: true,
    started_at: "2026-12-08T10:00:00Z",
  });
  const { store } = setup({ list: [alice] });
  await store.refresh();
  await store.follow(live);
  assert.deepEqual(store.getState().read, ["bob.hang|2026-12-08T10:00:00Z"]);
});

test("notifications are chosen at once, sent with the choice, and put back if refused", async () => {
  const { store, calls } = setup({ list: [alice] });
  await store.refresh();
  const done = store.setNotify("alice.hang", false);
  assert.equal(store.getState().channels[0]?.notify, false);
  await done;
  const put = calls.find((c) => c.method === "PUT");
  assert.equal(put?.url, "/api/channels/alice/follow");
  assert.equal(put?.body, '{"notify":false}');

  const refused = setup({ list: [alice], refuse: { "PUT /api/channels/alice/follow": 429 } });
  await refused.store.refresh();
  await refused.store.setNotify("alice.hang", false);
  assert.equal(refused.store.getState().channels[0]?.notify, true);
  assert.match(refused.store.getState().message, /Could not change notifications for Alice/);
});

test("Undo brings back a silenced channel silenced, and an ordinary one without a body", async () => {
  const silenced = { ...alice, notify: false };
  const first = setup({ list: [silenced] });
  await first.store.refresh();
  await first.store.unfollow("alice.hang");
  await first.store.undo();
  assert.equal(first.calls.filter((c) => c.method === "PUT").at(-1)?.body, '{"notify":false}');

  const second = setup({ list: [alice] });
  await second.store.refresh();
  await second.store.unfollow("alice.hang");
  await second.store.undo();
  assert.equal(second.calls.filter((c) => c.method === "PUT").at(-1)?.body, undefined);
});

test("a deferred anonymous follow stops if the opt-out cannot be saved", async (t) => {
  const { store, calls, signInNow } = setup({ signedIn: false, signIn: () => true });
  const save = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "unavailable" }, { status: 503 }),
  );
  const stop = store.subscribe(() => undefined);
  t.after(stop);
  await store.refresh();
  await store.follow({ ...bob, hideName: true });
  signInNow();
  store.restart();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(save.mock.calls.length, 1);
  assert.equal(save.mock.calls[0].arguments[0], "/api/me/follow-alerts");
  assert.equal(
    calls.some((c) => c.method === "PUT"),
    false,
  );
  assert.equal(store.getState().channels.length, 0);
});

test("the page is told once the server has taken a follow, and not when it refuses", async () => {
  const taken = setup();
  const refused = setup({ refuse: { "PUT /api/channels/alice/follow": 500 } });
  for (const { store, deps } of [taken, refused]) {
    let told = 0;
    deps.saved = () => told++;
    await store.refresh();
    await store.follow({ name: "Alice", broadcast: "alice.hang" });
    assert.equal(told, store === taken.store ? 1 : 0);
  }
});
