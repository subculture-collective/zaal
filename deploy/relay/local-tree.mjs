// A relay tree on this machine: the home relay, and in each of two regions an origin relay
// with two edges, on the configuration tree.mjs writes for real servers. tree.e2e.mjs and
// latency.mjs drive it; `make relay-tree` runs it by hand:
//
//   node deploy/relay/local-tree.mjs [--port <first>] [--broadcast <name>]
//
// It publishes a test pattern to the home relay once and prints a watch command for every
// relay, until Ctrl-C. Everything it writes is in .tools/relay-tree.
//
// To spread a tree over machines, give each the --part of it to run, `home` or a region's
// id, a copy of the same --tree, a file like tree.example.json with addresses as hosts, and
// one of the --dir that home made from it, without signing.jwk. Relays on one machine need
// ports of their own; see `ports` below. --relay-env NAME=VALUE adds to every relay's
// environment.
import { execFileSync, spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { barcodeArgs } from "../../web/e2e/publish-barcode.ts";
import { relayConfig, relays, watchOnly } from "./tree.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const bin = (name) => path.join(root, ".tools/bin", name);
const viewer = path.join(root, "tools/load/viewer/target/release/switch-tv-load-viewer");
// The moq binaries refuse to start with an unknown MOQ_* variable in their environment.
const clean = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("MOQ_")),
);

/** A relay's internal listener and auth server, beside its public port. */
const ports = (url) => {
  const port = Number(new URL(url).port);
  return { internal: port + 10, auth: port + 20 };
};

/** Two regions of three relays on `host`, on the 7 ports from `first` up. */
export function localTree(first, host = "127.0.0.1") {
  const relay = (id, n) => ({ id, host: `${host}:${first + n}` });
  const region = (id, n) => ({
    id,
    origin: relay(`${id}-origin`, n),
    edges: [relay(`${id}-1`, n + 1), relay(`${id}-2`, n + 2)],
  });
  return { home: `https://${host}:${first}`, regions: [region("eu", 1), region("us", 4)] };
}

/**
 * Keys and certificates for the tree in `dir`, made once: the signing key, the public half
 * the home relay checks tokens with, the copy of it for the other relays, their credential,
 * and a test authority with a certificate for every host.
 */
export function prepare(dir, tree) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = (name) => path.join(dir, name);
  if (existsSync(file("relay.crt"))) return;
  const moq = (...args) => execFileSync(bin("moq"), ["auth", ...args], { env: clean });
  const key = ["--algorithm", "EdDSA", "--out", file("signing.jwk")];
  moq("generate", ...key, "--public", file("public.jwk"));
  writeFileSync(file("watch-only.jwk"), watchOnly(readFileSync(file("public.jwk"), "utf8")));
  writeFileSync(file("peer.jwt"), sign(dir, { subscribe: "" }), { mode: 0o600 });

  const hosts = new Set([tree.home, ...relays(tree).map((relay) => relay.url)]);
  const names = [...hosts].map((url) => `IP:${new URL(url).hostname}`);
  const openssl = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  // Chromium takes a certificate pinned by its hash only if it lasts under 14 days.
  const ca = ["-x509", "-days", "10", "-subj", "/CN=relay tree test"];
  openssl("req", ...ca, ...ec, "-keyout", "ca.key", "-out", "ca.crt");
  const leaf = ["-x509", "-CA", "ca.crt", "-CAkey", "ca.key", "-days", "10", "-subj", "/CN=relay"];
  const san = `subjectAltName=${[...new Set(names)].join(",")}`;
  const usage = ["-addext", san, "-addext", "basicConstraints=critical,CA:FALSE"];
  openssl("req", ...leaf, ...ec, ...usage, "-keyout", "relay.key", "-out", "relay.crt");
}

/** A relay token signed with the tree's key, to `publish` or `subscribe` to a prefix. */
export function sign(dir, { publish, subscribe, ttl = "6h" }) {
  const args = ["auth", "sign", "--key", path.join(dir, "signing.jwk"), "--ttl", ttl];
  if (publish !== undefined) args.push("--publish", publish);
  if (subscribe !== undefined) args.push("--subscribe", subscribe);
  return execFileSync(bin("moq"), args, { env: clean, encoding: "utf8" }).trim();
}

/** The processes of a tree, or of the parts of it that run here. */
export class LocalTree {
  #children = new Map();

  /**
   * `prefix(part)` is the command that runs a part's processes, such as nsenter.
   * `relayEnv` is more of the relays' environment, over what is set here.
   */
  constructor(dir, tree, { prefix = () => [], relayEnv = {} } = {}) {
    Object.assign(this, { dir, tree, prefix, relayEnv, relays: relays(tree) });
    mkdirSync(path.join(dir, "logs"), { recursive: true });
  }

  file(name) {
    return path.join(this.dir, name);
  }

  url(id) {
    return id === "home" ? `${this.tree.home}/` : this.relay(id).url;
  }

  relay(id) {
    const relay = this.relays.find((candidate) => candidate.id === id);
    if (!relay) throw new Error(`no relay ${id}`);
    return relay;
  }

  #part(id) {
    return id === "home" ? "home" : this.relay(id).region;
  }

  /** Runs a command in the part of the tree that holds relay `id`. */
  spawn(name, id, [command, ...args], { env, stdin = "ignore", stdout } = {}) {
    const log = openSync(this.file(`logs/${name}.log`), "a");
    const [first, ...rest] = [...this.prefix(this.#part(id)), command, ...args];
    const child = spawn(first, rest, {
      env: { ...clean, ...env },
      stdio: [stdin, stdout ?? log, log],
    });
    this.#children.set(name, child);
    return child;
  }

  /** What a relay's internal listener answers, asked from where the relay runs. */
  internal(id, page) {
    const address = `http://127.0.0.1:${ports(this.url(id)).internal}/${page}`;
    const [command, ...args] = [...this.prefix(this.#part(id)), "curl", "-fsS", address];
    return execFileSync(command, args, { encoding: "utf8", stdio: "pipe" });
  }

  /** Starts relay `id` and its auth server, and waits until it serves and has its upstreams. */
  async start(id) {
    const url = new URL(this.url(id));
    const { internal, auth } = ports(url.href);
    const home = id === "home";
    const config = this.file(`${id}.toml`);
    // The home relay's configuration is in relay.toml and takes no part in this; what counts
    // here is its auth server and that it dials nobody.
    writeFileSync(config, home ? "[stats]\nenabled = true\n" : relayConfig(this.relay(id)));
    const key = this.file(home ? "public.jwk" : "watch-only.jwk");
    const authArgs = ["auth", "serve", "--listen", `127.0.0.1:${auth}`, "--key", key];
    if (!this.#children.has(`${id}-auth`)) this.spawn(`${id}-auth`, id, [bin("moq"), ...authArgs]);
    const [certificate, privateKey] = [this.file("relay.crt"), this.file("relay.key")];
    this.spawn(id, id, [bin("moq-relay"), config], {
      env: {
        MOQ_LISTEN: url.host,
        MOQ_LISTEN_TLS_CERT: certificate,
        MOQ_LISTEN_TLS_KEY: privateKey,
        MOQ_WEB_HTTPS_LISTEN: url.host,
        MOQ_WEB_HTTPS_CERT: certificate,
        MOQ_WEB_HTTPS_KEY: privateKey,
        MOQ_AUTH_URL: `http://127.0.0.1:${auth}/`,
        MOQ_INTERNAL_LISTEN: `127.0.0.1:${internal}`,
        // Offload hands netem several datagrams as one packet (spikes/s1-impairment).
        MOQ_QUIC_GSO: "false",
        ...(home
          ? {}
          : {
              MOQ_CLUSTER_TOKEN: this.file("peer.jwt"),
              MOQ_CONNECT_TLS_ROOT: this.file("ca.crt"),
            }),
        ...this.relayEnv,
      },
    });
    await until(`relay ${id}`, () => {
      const { nodes } = JSON.parse(this.internal(id, "nodes"));
      return nodes.every((node) => node.connections.length > 0);
    });
  }

  /** The process ID of relay `id`, or of anything else started here by its name. */
  pid(name) {
    return this.#children.get(name)?.pid;
  }

  /** Stops process `name`, at once with SIGKILL. */
  async stop(name, signal = "SIGKILL") {
    const child = this.#children.get(name);
    this.#children.delete(name);
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill(signal);
    await exited;
  }

  async stopAll() {
    await Promise.all([...this.#children.keys()].map((name) => this.stop(name)));
  }

  /** Publishes a test pattern to the home relay, with the time burned into each picture. */
  publish(broadcast) {
    const encoder = this.spawn("encoder", "home", ["ffmpeg", ...barcodeArgs("-")], {
      stdout: "pipe",
    });
    const token = sign(this.dir, { publish: broadcast });
    this.publisher("publisher", "home", broadcast, token, encoder.stdout);
    encoder.stdout.destroy();
  }

  /** Publishes MPEG-TS from `stdin` to relay `id`, or ends with an error if refused. */
  publisher(name, id, broadcast, token, stdin = "pipe") {
    // By its hash and not by our CA: moq watches a CA's file with inotify, and a user has 128
    // of those watchers, which is fewer than the publishers of a scale test.
    const pin = new X509Certificate(readFileSync(this.file("relay.crt"))).fingerprint256;
    const connect = ["--connect", this.url(id)];
    connect.push("--connect-tls-fingerprint", pin.replaceAll(":", "").toLowerCase());
    const args = [...connect, "--broadcast", broadcast, "import", "ts"];
    const env = { MOQ_CONNECT_TOKEN: token };
    return this.spawn(name, id, [bin("moq"), ...args], { env, stdin });
  }

  /**
   * Runs `count` viewers beside relay `ids[0]` for `ms`, who go through `ids` in turn when a
   * relay fails them. Returns for each the times of its pictures, `media`, as capture and
   * arrival, and of each relay it joined, `joined`, all in Unix milliseconds.
   */
  async watch(ids, { broadcast, count = 1, ms }) {
    const args = ["--viewers", String(count), "--ramp-ms", "0", "--broadcast", broadcast];
    args.push("--until-ms", String(Date.now() + ms));
    for (const id of ids) args.push("--url", this.url(id));
    const child = this.spawn(`viewers-${ids[0]}`, ids[0], [viewer, ...args], {
      env: {
        LOAD_TOKEN: sign(this.dir, { subscribe: broadcast }),
        LOAD_TLS_ROOT: this.file("ca.crt"),
      },
      stdout: "pipe",
    });
    let text = "";
    for await (const chunk of child.stdout.setEncoding("utf8")) text += chunk;
    const viewers = Array.from({ length: count }, () => ({ media: [], joined: [] }));
    for (const line of text.trimEnd().split("\n")) {
      const [kind, index, ...values] = line.split("\t");
      const { media, joined } = viewers[Number(index)];
      if (kind === "media") media.push({ capture: values[0], arrival: Number(values[2]) });
      if (kind === "relay") joined.push({ at: Number(values[0]), relay: ids[Number(values[1])] });
    }
    return viewers;
  }
}

async function until(what, ready, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (ready()) return;
    } catch {
      // Not yet.
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "4860" },
      broadcast: { type: "string", default: "test.hang" },
      dir: { type: "string", default: path.join(root, ".tools/relay-tree") },
      tree: { type: "string" },
      part: { type: "string", multiple: true },
      "relay-env": { type: "string", multiple: true, default: [] },
    },
  });
  const tree = values.tree
    ? JSON.parse(readFileSync(values.tree, "utf8"))
    : localTree(Number(values.port));
  prepare(values.dir, tree);
  const relayEnv = values["relay-env"].map((text) => text.split(/=(.*)/s, 2));
  const local = new LocalTree(values.dir, tree, {
    relayEnv: Object.fromEntries(relayEnv),
  });
  const parts = values.part ?? ["home", ...tree.regions.map((region) => region.id)];
  const stopped = new Promise((resolve) => {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, resolve);
  });
  try {
    if (parts.includes("home")) {
      await local.start("home");
      local.publish(values.broadcast);
    }
    for (const relay of local.relays) if (parts.includes(relay.region)) await local.start(relay.id);
    console.log(`relay tree: ${values.broadcast} is on every relay; Ctrl-C stops them all\n`);
    // Only home has the signing key.
    if (parts.includes("home")) {
      const token = sign(values.dir, { subscribe: values.broadcast });
      const watch = `.tools/bin/moq --connect-tls-root ${local.file("ca.crt")} --broadcast ${values.broadcast}`;
      for (const id of ["home", ...local.relays.map((relay) => relay.id)]) {
        const url = `${local.url(id)}?jwt=${token}`;
        console.log(`${id}:\n  ${watch} --connect '${url}' export ts | ffplay -\n`);
      }
    }
    await stopped;
  } finally {
    await local.stopAll();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
