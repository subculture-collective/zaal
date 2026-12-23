import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { relayConfig, relays, watchOnly } from "./tree.mjs";

const example = () =>
  JSON.parse(readFileSync(new URL("tree.example.json", import.meta.url), "utf8"));

test("edges get their streams from their region's origin, and from home without it", () => {
  const all = relays(example());
  const [origin, edge] = all;
  assert.equal(origin.role, "origin");
  assert.deepEqual(origin.upstreams, [{ url: "https://relay.example.com/", cost: 1 }]);
  assert.equal(edge.role, "edge");
  assert.deepEqual(
    edge.upstreams.map((up) => up.url),
    [origin.url, "https://relay.example.com/"],
  );
  assert.ok(edge.upstreams[0].cost < edge.upstreams[1].cost);
});

test("a relay's configuration has every setting filled in", () => {
  for (const relay of relays(example())) {
    const config = relayConfig(relay);
    assert.doesNotMatch(config, /\{[A-Z_]+\}|undefined/);
    assert.ok(config.includes(`/certificates/${relay.host}.crt`));
    assert.ok(config.includes(`node = "${relay.id}"`));
    for (const { url } of relay.upstreams) assert.ok(config.includes(`url = "${url}"`));
  }
});

test("a mistake in the description is refused", () => {
  const wrong = [
    [(tree) => delete tree.home, /needs "home"/],
    [(tree) => (tree.home = "http://relay.example.com"), /https URL/],
    [(tree) => (tree.regions[0].edge = []), /unknown "edge"/],
    [(tree) => delete tree.regions[0].origin.host, /needs "host"/],
    [(tree) => (tree.regions[0].origin.host = "a.example/b"), /not a host name/],
    [(tree) => (tree.regions[0].id = "EU"), /lower-case/],
    [(tree) => (tree.regions[1].id = tree.regions[0].id), /same id/],
    [(tree) => (tree.regions[1].origin.id = tree.regions[0].origin.id), /two relays have the id/],
    [(tree) => (tree.regions[1].origin.host = tree.regions[0].origin.host), /have the host/],
  ];
  for (const [change, message] of wrong) {
    const tree = example();
    change(tree);
    assert.throws(() => relays(tree), message);
  }
});

test("the remote copy of the public key admits no publisher, in either of moq's encodings", () => {
  const jwk = JSON.stringify({ kty: "OKP", kid: "1", x: "abc" });
  for (const file of [jwk, Buffer.from(jwk).toString("base64url")]) {
    const copy = JSON.parse(watchOnly(file));
    assert.deepEqual(copy, { ...JSON.parse(jwk), scope: { subscribe: ["**"] } });
  }
  const secret = JSON.stringify({ ...JSON.parse(jwk), d: "secret" });
  assert.throws(() => watchOnly(secret), /private/);
});
