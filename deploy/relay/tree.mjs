// The relays below the home relay, from one short description of the regions
// (tree.example.json; README.md, "Relays in other regions"):
//
//   node deploy/relay/tree.mjs <tree.json> list
//   node deploy/relay/tree.mjs <tree.json> config <relay id>
//   node deploy/relay/tree.mjs <tree.json> env <relay id>
//   node deploy/relay/tree.mjs <tree.json> delivery
//   node deploy/relay/tree.mjs <public.jwk> key
//
// `list` prints each relay with where it gets its streams. `config` prints a relay's
// relay.toml, which is tree-relay.toml with that relay's settings filled in. `env`
// prints what its other units need. `key` prints the copy of the home relay's public key
// that goes with it. remote.sh sends all three to the relay's server. `delivery` prints the
// relays that viewers watch from, as a start for the control plane's DELIVERY_CONFIG.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** What a link from an edge straight to the home relay costs, against 1 for the link to its
 * region's origin: more than any way through the origin, so it carries nothing until the
 * origin is lost. */
const BACKUP_COST = 10;

/** Where a remote relay's relayhealth answers (remote/switch-tv-relay-health.service). */
const healthUrl = (relay) => `https://${relay.host}:8443/health`;

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Fails unless `object` has every one of `needed` and nothing but those and `optional`. */
function fields(where, object, needed, optional = []) {
  if (typeof object !== "object" || object === null) throw new Error(`${where}: need an object`);
  for (const name of needed) if (!(name in object)) throw new Error(`${where}: needs "${name}"`);
  for (const name of Object.keys(object)) {
    if (![...needed, ...optional].includes(name)) throw new Error(`${where}: unknown "${name}"`);
  }
}

/** A relay's address: a host name, with a port only in tests. */
function relayUrl(where, host) {
  const url = URL.parse(`https://${host}/`);
  if (!url || url.host !== host) throw new Error(`${where}: "${host}" is not a host name`);
  return url.href;
}

/**
 * Every relay of the tree below the home relay, each region's origin before its edges, with
 * its upstreams in the order it prefers them.
 */
export function relays(tree) {
  fields("tree", tree, ["home", "regions"]);
  const home = URL.parse(tree.home);
  if (home?.protocol !== "https:" || home.pathname !== "/" || home.search) {
    throw new Error('tree: "home" needs an https URL without a path');
  }
  const all = [];
  for (const region of tree.regions) {
    fields("region", region, ["id", "origin"], ["edges"]);
    const add = (role, relay, upstreams) => {
      fields(`region ${region.id}`, relay, ["id", "host"]);
      const url = relayUrl(relay.id, relay.host);
      all.push({ id: relay.id, region: region.id, role, host: relay.host, url, upstreams });
      return url;
    };
    const origin = add("origin", region.origin, [{ url: home.href, cost: 1 }]);
    for (const edge of region.edges ?? []) {
      add("edge", edge, [
        { url: origin, cost: 1 },
        { url: home.href, cost: BACKUP_COST },
      ]);
    }
  }
  for (const id of [...tree.regions, ...all].map((named) => named.id)) {
    if (!ID.test(id)) throw new Error(`"${id}": need lower-case letters, digits and hyphens`);
  }
  if ([...tree.regions, ...all].some(({ id }) => id === "home")) {
    throw new Error('"home" is the home relay\'s id');
  }
  for (const key of ["id", "host"]) {
    const seen = all.map((relay) => relay[key]);
    const twice = seen.find((value, i) => seen.indexOf(value) !== i);
    if (twice) throw new Error(`two relays have the ${key} "${twice}"`);
  }
  const regions = tree.regions.map((region) => region.id);
  if (new Set(regions).size < regions.length) throw new Error("two regions have the same id");
  return all;
}

/** relay.toml for one of `relays(tree)`. */
export function relayConfig(relay) {
  const upstreams = relay.upstreams.map(
    ({ url, cost }) => `  { url = "${url}", cost = ${cost}, upstream = true },`,
  );
  const settings = {
    RELAY_ID: relay.id,
    RELAY_HOST: relay.host,
    UPSTREAMS: upstreams.join("\n"),
  };
  const template = readFileSync(new URL("tree-relay.toml", import.meta.url), "utf8");
  return template.replace(/\{([A-Z_]+)\}/g, (_, name) => settings[name]);
}

/** The environment file of a relay's other units. */
export function relayEnv(tree, relay) {
  const origin = relays(tree).find(
    ({ region, role }) => region === relay.region && role === "origin",
  );
  return [
    `RELAY_HOST=${relay.host}`,
    `RELAY_HOME=${new URL(tree.home).href}`,
    `RELAY_ORIGIN_HEALTH=${relay.role === "edge" ? healthUrl(origin) : ""}`,
    "",
  ].join("\n");
}

/**
 * The relays that viewers watch from, in the form of DELIVERY_CONFIG: the home relay, and
 * each region's edges, or its origin if it has none.
 */
export function delivery(tree) {
  const relay = (id, region, url, health_url) => ({ id, region, vendor: "own", url, health_url });
  const home = new URL(tree.home);
  const all = relays(tree);
  const serving = all.filter(
    ({ role, region }) =>
      role === "edge" || !all.some((other) => other.region === region && other.role === "edge"),
  );
  return {
    relays: [
      relay("home", "home", home.origin, new URL("health", home).href),
      ...serving.map((one) => relay(one.id, one.region, new URL(one.url).origin, healthUrl(one))),
    ],
    regions: tree.regions.map(({ id }) => ({ id, countries: [] })),
    default_region: "home",
  };
}

/**
 * A copy of a public key that admits no token to publish with, for a relay where nobody
 * publishes. moq calls this the key's scope.
 */
export function watchOnly(publicKey) {
  const jwk = JSON.parse(
    publicKey.trimStart().startsWith("{") ? publicKey : Buffer.from(publicKey, "base64url"),
  );
  if ("d" in jwk || "k" in jwk) throw new Error("this is the private key; give the public one");
  return `${JSON.stringify({ ...jwk, scope: { subscribe: ["**"] } })}\n`;
}

function main([file, command, id]) {
  if (command === "key") {
    process.stdout.write(watchOnly(readFileSync(file, "utf8")));
    return;
  }
  const tree = JSON.parse(readFileSync(file, "utf8"));
  const all = relays(tree);
  if (command === "list") {
    for (const relay of all) {
      const from = relay.upstreams.map((up) => new URL(up.url).host).join(", or ");
      console.log(`${relay.id}\t${relay.region} ${relay.role}\t${relay.host}\tfrom ${from}`);
    }
    return;
  }
  if (command === "delivery") {
    console.log(JSON.stringify(delivery(tree), null, 2));
    return;
  }
  if (command !== "config" && command !== "env") {
    throw new Error("usage: tree.mjs <file> list | config <id> | env <id> | delivery | key");
  }
  const relay = all.find((candidate) => candidate.id === id);
  if (!relay) throw new Error(`${file} has no relay "${id}"`);
  process.stdout.write(command === "env" ? relayEnv(tree, relay) : relayConfig(relay));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`tree: ${error.message}`);
    process.exit(1);
  }
}
