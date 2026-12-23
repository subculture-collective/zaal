// A broadcast published once to the home relay, watched from every relay of a tree of two
// regions (local-tree.mjs), while relays are killed under its viewers. `make e2e-tree`.
//
// The viewers are the load test's (tools/load/viewer) with a list of relays: they leave one
// after 2 s without a picture, which is when the browser player gives up on it too.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { LocalTree, localTree, prepare, sign } from "./local-tree.mjs";

const broadcast = "test.hang";
const edges = ["eu-1", "eu-2", "us-1", "us-2"];
/** How long the browser player waits before it tries MoQ again (RETRY_FIRST_MS in web/player). */
const PLAYER_RETRY_MS = 10_000;

const dir = mkdtempSync(path.join(process.env.RELAY_TREE_DIR ?? tmpdir(), "relay-tree-"));
const description = localTree(Number(process.env.RELAY_TREE_PORT ?? 4860));
prepare(dir, description);
const tree = new LocalTree(dir, description);
const relays = ["home", ...tree.relays.map((relay) => relay.id)];

before(async () => {
  for (const id of relays) await tree.start(id);
  tree.publish(broadcast);
  await sleep(2_000);
});
after(async () => {
  await tree.stopAll();
  rmSync(dir, { recursive: true });
});

test("the broadcast plays from every relay", async () => {
  const watched = await Promise.all(relays.map((id) => tree.watch([id], { broadcast, ms: 4_000 })));
  for (const [i, [viewer]] of watched.entries()) {
    assert.ok(viewer.media.length > 60, `${relays[i]}: ${viewer.media.length} pictures in 4 s`);
  }
});

test("a link carries the broadcast once, however many viewers are below it", async (t) => {
  /** Payload bytes a relay has taken in and sent out. */
  const bytes = (id) => {
    const text = tree.internal(id, "metrics");
    const total = (role) =>
      Number(text.match(new RegExp(`^moq_relay_bytes_total\\{.*role="${role}"\\} (\\d+)`, "m"))[1]);
    return { in: total("subscriber"), out: total("publisher") };
  };
  for (const count of [1, 10]) {
    const watching = edges.map((id) => tree.watch([id], { broadcast, count, ms: 8_000 }));
    await sleep(2_000);
    const start = Object.fromEntries(relays.map((id) => [id, bytes(id)]));
    await sleep(5_000);
    const end = Object.fromEntries(relays.map((id) => [id, bytes(id)]));
    await Promise.all(watching);
    const stream = end.home.in - start.home.in;
    const expected = (id) => {
      if (id === "home") return { in: 1, out: 2 };
      return { in: 1, out: id.endsWith("origin") ? 2 : count };
    };
    const rows = relays.map((id) => {
      const streams = (way) => (end[id][way] - start[id][way]) / stream;
      return { id, in: streams("in"), out: streams("out") };
    });
    for (const row of rows) {
      t.diagnostic(
        `${count} viewers an edge: ${row.id} takes in ${row.in.toFixed(2)} streams, sends ${row.out.toFixed(2)}`,
      );
    }
    for (const row of rows) {
      for (const way of ["in", "out"]) {
        const want = expected(row.id)[way];
        assert.ok(Math.abs(row[way] - want) < 0.1 * want + 0.05, `${row.id} ${way}: ${row[way]}`);
      }
    }
  }
});

test("an edge shows a viewer no more than home does, and lets nobody publish", async () => {
  const get = (id, page, token) => {
    const url = `${tree.url(id)}${page}${token ? `?jwt=${token}` : ""}`;
    const args = ["-sS", "--cacert", tree.file("ca.crt"), "-w", "\n%{http_code}", url];
    const lines = execFileSync("curl", args, { encoding: "utf8" }).split("\n");
    return { status: Number(lines.pop()), body: lines.join("\n") };
  };
  const mine = sign(dir, { subscribe: broadcast });
  const other = sign(dir, { subscribe: "other.hang" });
  for (const id of ["eu-origin", "eu-1"]) {
    assert.equal(get(id, "announced").status, 401);
    assert.equal(get(id, `fetch/${broadcast}/catalog.json`).status, 401);
    assert.equal(get(id, "announced", mine).body, broadcast);
    assert.equal(get(id, "announced", other).body, "");
    assert.equal(get(id, `fetch/${broadcast}/catalog.json`, other).status, 403);

    // The token is good at home, and the relay's own credential publishes nowhere.
    const token = sign(dir, { publish: "outside.hang" });
    const refused = tree.publisher(`outside-${id}`, id, "outside.hang", token);
    const [status] = await once(refused, "exit");
    assert.notEqual(status, 0, `${id} took a publisher`);
  }
  const peer = sign(dir, { subscribe: "" });
  const refused = tree.publisher("outside-peer", "home", "outside.hang", peer);
  const [status] = await once(refused, "exit");
  assert.notEqual(status, 0, "a relay's credential published at home");
  assert.equal(get("home", "announced", peer).body, broadcast);
});

/** Kills a relay under `watching` and returns each viewer's longest wait for a picture. */
async function kill(id, watching) {
  await sleep(3_000);
  const at = Date.now();
  await tree.stop(id);
  return (await watching).map(({ media, joined }) => {
    const back = media.findIndex(({ arrival }) => arrival > at + 500);
    assert.ok(back > 0, `no picture after ${id} was killed`);
    const waited = media[back].arrival - media[back - 1].arrival;
    return { waited, relay: joined.at(-1).relay, last: media.at(-1).arrival - at };
  });
}
const longest = (viewers) => Math.max(...viewers.map((viewer) => viewer.waited));

test("a killed edge's viewers move to the other edge of the region", async (t) => {
  const viewers = await kill(
    "eu-1",
    tree.watch(["eu-1", "eu-2"], { broadcast, count: 5, ms: 10_000 }),
  );
  for (const viewer of viewers) assert.equal(viewer.relay, "eu-2");
  t.diagnostic(`${longest(viewers)} ms without a picture`);
  assert.ok(longest(viewers) < PLAYER_RETRY_MS);
  await tree.start("eu-1");
});

test("without a region's origin, its edges get the broadcast from home", async (t) => {
  // They join the same edge again, because an open subscription does not move to the edge's
  // other upstream.
  const viewers = await kill(
    "us-origin",
    tree.watch(["us-1", "us-1"], { broadcast, count: 5, ms: 10_000 }),
  );
  t.diagnostic(`${longest(viewers)} ms without a picture`);
  assert.ok(longest(viewers) < PLAYER_RETRY_MS);

  const watching = tree.watch(["us-1", "us-1"], { broadcast, count: 5, ms: 9_000 });
  await sleep(2_000);
  await tree.start("us-origin");
  for (const { media, joined } of await watching) {
    const waits = media.slice(1).map((picture, i) => picture.arrival - media[i].arrival);
    t.diagnostic(`its return: ${Math.max(...waits)} ms, ${joined.length} joins`);
    assert.ok(Math.max(...waits) < PLAYER_RETRY_MS);
  }
});
