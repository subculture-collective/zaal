import assert from "node:assert/strict";
import test from "node:test";
import { watchAddress, watchQuery } from "./watch-url.ts";

const id = "20261205T211135.123456Z";

test("an ordinary channel and its recordings have clean addresses", () => {
  assert.equal(watchAddress({ broadcast: "alice.hang" }), "/watch/alice");
  assert.equal(
    watchAddress({ broadcast: "a_1.hang", recording: id }),
    `/watch/a_1/recordings/${id}`,
  );
  assert.equal(
    watchAddress(`?broadcast=alice.hang&recording=${id}&t=45&end=60&utm_source=chat`),
    `/watch/alice/recordings/${id}?t=45&end=60&utm_source=chat`,
  );
  // A recording name the server would refuse stays in the query, never in the path.
  assert.equal(
    watchAddress({ broadcast: "alice.hang", recording: "../x" }),
    "/watch/alice?recording=..%2Fx",
  );
});

test("any other broadcast keeps the query form", () => {
  for (const broadcast of [
    "live.hang/transcode.hang",
    "Alice.hang",
    "ab.hang",
    `${"a".repeat(26)}.hang`,
    "alice",
    "../alice.hang",
    "//outside.test.hang",
  ]) {
    const address = watchAddress({ broadcast, t: "5" });
    assert.ok(address.startsWith("/?"), address);
    const url = new URL(address, "https://zaal.example");
    assert.equal(url.origin, "https://zaal.example");
    assert.equal(url.searchParams.get("broadcast"), broadcast);
  }
});

test("both forms of an address read as the same watch query", () => {
  const query = `?broadcast=alice.hang&recording=${id}&t=45`;
  assert.equal(watchQuery("/", query), query);
  assert.equal(watchQuery("/vod.html", query), query);
  assert.equal(watchQuery(`/watch/alice/recordings/${id}`, "?t=45"), query);
  assert.equal(watchQuery(`/watch/alice/recordings/${id}/`, "?t=45"), query);
  assert.equal(watchQuery("/watch/alice", ""), "?broadcast=alice.hang");
  assert.equal(watchQuery("/watch/alice", "?recording=r1"), "?broadcast=alice.hang&recording=r1");
  // The path wins over the query.
  assert.equal(
    watchQuery(`/watch/alice/recordings/${id}`, "?broadcast=mallory.hang&recording=r1&t=45"),
    query,
  );
});

test("other paths are not watch pages", () => {
  for (const path of [
    "/",
    "/watch",
    "/watch/",
    "/watch/Alice",
    "/watch/al",
    "/watch/alice.hang",
    "/watch/%2F%2Foutside.test",
    "/watch//alice",
    "/watch/alice/recordings",
    "/watch/alice/recordings/r1",
    `/watch/alice/recordings/${id}/more`,
    `/watch/alice/clips/${id}`,
    "/@alice",
    "/browse",
  ]) {
    assert.equal(watchQuery(path, ""), undefined, path);
  }
});
