import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { delivery, relayConfig, relayEnv, relays, watchOnly } from "./tree.mjs";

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
    [(tree) => (tree.regions[1].origin.id = "home"), /home relay's id/],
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

test("viewers get the edges, or the origin of a region that has none", () => {
  const { relays: serving, default_region } = delivery(example());
  assert.deepEqual(
    serving.map(({ id, region }) => `${region}/${id}`),
    ["home/home", "eu/eu-1", "eu/eu-2", "us/us-1"],
  );
  assert.equal(default_region, "home");
  assert.equal(serving[1].url, "https://eu-1.relay.example.com");
  assert.equal(serving[1].health_url, "https://eu-1.relay.example.com:8443/health");
});

test("only an edge asks its region's origin for its health", () => {
  const [origin, edge] = relays(example());
  assert.match(relayEnv(example(), origin), /^RELAY_ORIGIN_HEALTH=$/m);
  const health = "https://eu-origin.relay.example.com:8443/health";
  assert.ok(relayEnv(example(), edge).includes(`RELAY_ORIGIN_HEALTH=${health}\n`));
});
