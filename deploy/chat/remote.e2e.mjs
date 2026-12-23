// remote-home.sh and remote.sh against two fresh Debian 13 machines: virtual ones, in a network
// of their own with Pebble, a small ACME server that stands in for Let's Encrypt. "home" gets
// NATS, the chat service, controld and the gateway of the production server, with deploy/tv's
// units, and "chat-1" is the rented server. The viewers run the page's own connection code
// (web/src/chat-session.ts). Takes 6 to 9 minutes. Not in CI. It needs KVM, qemu-system-x86_64,
// genisoimage, Go, `npm ci` in web/, and the same three downloads as deploy/relay/remote.e2e.mjs:
//
//   REMOTE_TEST_DIR=<directory> node --test deploy/chat/remote.e2e.mjs
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const files = process.env.REMOTE_TEST_DIR;
const mirror = "deb.debian.org";
const root = fileURLToPath(new URL("../..", import.meta.url));
if (!process.env.REMOTE_TEST_INSIDE) {
  execFileSync("scripts/install-chat.sh", { cwd: root, stdio: "inherit" });
  execFileSync("deploy/relay/lego.sh", [".tools/bin/lego"], { cwd: root, stdio: "inherit" });
  // The machines' only way out of their network: to Debian's packages, through a socket file.
  const socket = path.join(files, `mirror-${process.pid}.sock`);
  const tunnel = net.createServer((client) => pipe(client, net.connect(443, mirror)));
  await once(tunnel.listen(socket), "listening");
  // Unprivileged namespaces: real ports and host names, and nothing of it on this host.
  const flags = ["--user", "--map-root-user", "--net", "--mount", "--pid", "--fork"];
  const self = [process.execPath, "--test-reporter=spec", fileURLToPath(import.meta.url)];
  const env = { ...process.env, REMOTE_TEST_INSIDE: socket };
  // Without it the inner tests report to this process's runner instead of printing.
  delete env.NODE_TEST_CONTEXT;
  env.PATH += ":/usr/sbin:/sbin";
  const inside = spawn("unshare", [...flags, "--mount-proc", "--kill-child", ...self], {
    stdio: "inherit",
    env,
  });
  const [status] = await once(inside, "exit");
  rmSync(socket, { force: true });
  process.exit(status ?? 1);
}

function pipe(a, b) {
  a.pipe(b).pipe(a);
  a.on("error", () => b.destroy());
  b.on("error", () => a.destroy());
}

const here = "10.251.0.1";
const addresses = { "chat-1": "10.251.0.2", home: "10.251.0.3" };
const host = "chat-1.zaal.test";
const site = "https://zaal.subcult.tv";
// Of the gateway at home, and of controld.
const secret = "5ec7e7".repeat(12).slice(0, 64);
const channel = "chat:streamer.hang";
const work = mkdtempSync(path.join(files, "run-"));
const file = (name) => path.join(work, name);
const children = [];
const machines = {};

const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8", stdio: "pipe" });
function start(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "ignore", "inherit"], ...options });
  children.push(child);
  return child;
}
const sshArgs = (machine) => [
  ...["-F", "none", "-i", file("ssh"), "-o", `UserKnownHostsFile=${file("known_hosts")}`],
  ...["-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=3", "-o", "LogLevel=ERROR"],
  `root@${addresses[machine]}`,
];
const ssh = (machine, command, input) =>
  execFileSync("ssh", [...sshArgs(machine), command], {
    encoding: "utf8",
    input,
    stdio: "pipe",
    maxBuffer: 1e8,
  }).trim();

/** Runs a command that may need the internet, which this process passes on meanwhile. */
async function long(machine, command) {
  const child = spawn("ssh", [...sshArgs(machine), command], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (text) => {
      output += text;
    });
  }
  const [status] = await once(child, "close");
  assert.equal(status, 0, output);
  return output;
}
/** Runs a script of this folder at home, and returns what it printed. */
const atHome = (command) => long("home", `cd /srv/zaal && deploy/chat/${command}`);
async function until(what, ready, seconds = 60) {
  const deadline = Date.now() + seconds * 1000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}
const gatewayPid = () => ssh("chat-1", "pgrep -x centrifugo || true");

// --- Viewers. Each runs in a context that says who asks controld and where they connected.
const require = createRequire(path.join(root, "web/package.json"));
const { WebSocket } = require("ws");
const context = new AsyncLocalStorage();
const home = "ws://127.0.0.1:4705/connection/websocket";
const elsewhere = `wss://${host}/connection/websocket`;
const plainFetch = globalThis.fetch;
globalThis.fetch = (url, options = {}) =>
  plainFetch(`http://127.0.0.1:4701${url}`, {
    ...options,
    headers: { cookie: context.getStore().cookie },
  });
globalThis.WebSocket = class extends WebSocket {
  constructor(url) {
    // As a browser sends it.
    super(url, { origin: site, ca: readFileSync(file("ca.crt")) });
    context.getStore().at = url;
  }
};
const { openSession } = await import(path.join(root, "web/src/chat-session.ts"));

/** Opens the channel's chat as a page does, signed in as `name` or as a guest. */
function join(name) {
  const viewer = {
    cookie: name ? `__Host-session=${name}-session` : "",
    at: "",
    heard: [],
    joins: [],
  };
  return context.run(viewer, async () => {
    const { client } = await openSession(home, channel);
    viewer.rpc = async (method, data) =>
      (await client.rpc(`chat:${method}`, { channel, ...data })).data;
    const sub = client.newSubscription(channel);
    sub.on("publication", ({ data }) => viewer.heard.push(data));
    sub.on("subscribed", () => {
      void viewer.rpc("history", {}).then((history) => {
        viewer.history = history;
        viewer.joins.push(Date.now());
      });
    });
    sub.subscribe();
    client.connect();
    viewer.leave = () => client.disconnect();
    viewers.push(viewer);
    await until(`${name ?? "a guest"} in chat`, () => viewer.joins.length, 15);
    return viewer;
  });
}
const viewers = [];
const texts = (viewer) =>
  viewer.heard
    .filter(({ type }) => type === "batch")
    .flatMap(({ messages }) => messages.map(({ text }) => text));

/** Waits until messages go from one viewer to another, after a restart at home. */
async function heard(from, to) {
  await until("a message", async () => {
    await from.rpc("send", { text: "are you there?" }).catch(() => {});
    await sleep(1_000);
    return texts(to).includes("are you there?");
  });
}

/** Seconds until every viewer is in chat again, at `place`, after `lose` takes their gateway. */
async function backAfter(lost, place, lose) {
  const joins = lost.map((viewer) => viewer.joins.length);
  const began = Date.now();
  await lose();
  await until("viewers back in chat", () => lost.every((v, i) => v.joins.length > joins[i]), 30);
  for (const viewer of lost) assert.equal(viewer.at, place);
  return (Math.max(...lost.map((viewer) => viewer.joins.at(-1))) - began) / 1000;
}
/** Waits until controld sends viewers to the server. */
const listed = (yes = true) =>
  until(
    "controld's list",
    () =>
      context.run({ cookie: "" }, async () => {
        const reply = await fetch(`/api/chat/gateways?channel=${channel}`).catch(() => null);
        return reply?.ok && (await reply.json()).gateways.length === (yes ? 1 : 0);
      }),
    40,
  );

/** The status the server answers a request with, asked by a client that is not a browser. */
function status(...args) {
  const curl = ["-s", "--http1.1", "-m", "3", "--cacert", file("ca.crt"), "-o", "/dev/null"];
  return spawnSync("curl", [...curl, "-w", "%{http_code}", ...args], { encoding: "utf8" }).stdout;
}

async function crowd() {
  await until("the gateway", () => status(elsewhere.replace("wss", "https")) === "400");
  await listed();
  const people = await Promise.all([join("ada"), join("bob"), join(), join()]);
  for (const viewer of people) assert.equal(viewer.at, elsewhere);
  return people;
}

function boot(name, tap, mac) {
  const seed = `seed-${name}`;
  mkdirSync(file(seed));
  writeFileSync(file(`${seed}/meta-data`), `instance-id: ${name}\nlocal-hostname: ${name}\n`);
  writeFileSync(
    file(`${seed}/user-data`),
    `#cloud-config\ndisable_root: false\nusers:\n  - name: root\n    ssh_authorized_keys: ["${readFileSync(file("ssh.pub"), "utf8").trim()}"]\n`,
  );
  writeFileSync(
    file(`${seed}/network-config`),
    `version: 2\nethernets:\n  nic:\n    match: {name: "e*"}\n    addresses: [${addresses[name]}/24]\n    gateway4: ${here}\n`,
  );
  const parts = ["user-data", "meta-data", "network-config"].map((part) => file(`${seed}/${part}`));
  run("genisoimage", "-quiet", "-V", "cidata", "-J", "-r", "-o", file(`${seed}.iso`), ...parts);
  const image = path.join(files, "image.qcow2");
  run("qemu-img", "create", "-q", "-f", "qcow2", "-b", image, "-F", "qcow2", file(name), "40G");
  run("ip", "tuntap", "add", tap, "mode", "tap");
  run("ip", "link", "set", tap, "master", "br0", "up");
  machines[name] = start("qemu-system-x86_64", [
    ...["-accel", "kvm", "-cpu", "host", "-smp", "2", "-m", "1536", "-display", "none"],
    ...["-drive", `file=${file(name)},if=virtio`, "-cdrom", file(`${seed}.iso`)],
    ...["-netdev", `tap,id=net,ifname=${tap},script=no,downscript=no`],
    ...["-device", `virtio-net-pci,netdev=net,mac=${mac}`],
    ...["-serial", `file:${file(`${name}.log`)}`],
  ]);
}

function startAcme() {
  const issue = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  run(
    ...["openssl", "req", "-x509", ...issue, "-days", "10", "-subj", "/CN=test"],
    ...["-keyout", file("ca.key"), "-out", file("ca.crt")],
  );
  run(
    ...["openssl", "req", "-x509", "-CA", file("ca.crt"), "-CAkey", file("ca.key"), ...issue],
    ...["-days", "10", "-subj", "/CN=acme", "-addext", "subjectAltName=DNS:acme.test"],
    ...["-addext", "basicConstraints=critical,CA:FALSE"],
    ...["-keyout", file("acme.key"), "-out", file("acme.crt")],
  );
  // Pebble resolves every name to the rented server, and checks its port 80.
  const dns = ["-defaultIPv4", addresses["chat-1"], "-defaultIPv6", ""];
  const off = ["-http01", "", "-https01", "", "-tlsalpn01", "", "-doh", ""];
  const listen = ["-dnsserver", `${here}:8053`, "-management", `${here}:8055`];
  start(path.join(files, "pebble-challtestsrv"), [...dns, ...off, ...listen]);
  const pebble = {
    listenAddress: `${here}:14000`,
    managementListenAddress: `${here}:15000`,
    certificate: file("acme.crt"),
    privateKey: file("acme.key"),
    httpPort: 80,
    tlsPort: 443,
  };
  writeFileSync(file("pebble.json"), JSON.stringify({ pebble }));
  const args = ["-config", file("pebble.json"), "-dnsserver", `${here}:8053`];
  start(path.join(files, "pebble"), args, { env: { ...process.env, PEBBLE_VA_NOSLEEP: "1" } });
  return until("Pebble", () => {
    const acmeRoot = "https://acme.test:15000/roots/0";
    const { status, stdout } = spawnSync("curl", ["-fsS", "--cacert", file("ca.crt"), acmeRoot]);
    if (status === 0) appendFileSync(file("ca.crt"), stdout);
    return status === 0;
  });
}

/** Installs the production server's chat at home, as deploy/tv/install.sh does. */
async function installHome() {
  const stage = file("home-files");
  const [bin, etc, units] = ["usr/local/lib/switch-tv/bin", "etc/switch-tv", "etc/systemd/system"];
  for (const dir of [
    bin,
    `${etc}/chat`,
    units,
    "srv/zaal/.tools/bin",
    "srv/zaal/deploy/relay",
    "usr/local/bin",
  ]) {
    mkdirSync(path.join(stage, dir), { recursive: true });
  }
  const go = (to, from) =>
    execFileSync("go", ["build", "-o", path.join(stage, bin, to), from], {
      cwd: path.join(root, "control"),
      stdio: "inherit",
    });
  go("chatd", "./chat/cmd/chatd");
  go("controld", "./cmd/controld");
  const copy = (to, ...from) =>
    run("cp", "-r", ...from.map((name) => path.join(root, name)), path.join(stage, to));
  const tools = ["centrifugo", "nats-server"].map((name) => `.tools/bin/${name}`);
  copy(bin, ...tools);
  copy(`${etc}/chat`, "deploy/tv/nats.conf", "deploy/chat/centrifugo.json");
  copy("srv/zaal", "scripts");
  copy("srv/zaal/deploy", "deploy/chat", "deploy/tv");
  copy("srv/zaal/deploy/relay", "deploy/relay/lego.sh");
  copy("srv/zaal/.tools/bin", ...tools, ".tools/bin/lego");
  run("cp", process.execPath, path.join(stage, "usr/local/bin/node"));

  const put = (name, text) => writeFileSync(path.join(stage, name), text);
  put(`${etc}/chat/token-secret`, `${secret}\n`);
  put(`${etc}/chat/gateway.env`, `CENTRIFUGO_CLIENT_TOKEN_HMAC_SECRET_KEY=${secret}\n`);
  put(`${etc}/site.env`, `LAN_ADDRESS=${addresses.home}\n`);
  for (const unit of ["nats", "chat", "chat-gateway"].map((name) => `switch-tv-${name}.service`)) {
    const env = { ...process.env, SITE_ENV: path.join(stage, etc, "site.env") };
    put(
      `${units}/${unit}`,
      execFileSync(path.join(root, "deploy/render.sh"), [path.join(root, "deploy/tv", unit)], {
        env,
      }),
    );
  }
  // controld without the settings of what this test leaves out.
  put(
    `${units}/switch-tv-control.service`,
    `[Unit]
After=postgresql.service
[Service]
User=postgres
Environment=DATABASE_URL=postgres:///postgres?host=/run/postgresql
Environment=CONTROL_ADDR=127.0.0.1:4701 INTERNAL_ADDR=127.0.0.1:4702 NATS_URL=nats://127.0.0.1:4704
Environment=PUBLIC_URL=${site} MAIL_DIR=/tmp LIVEKIT_URL=ws://127.0.0.1:1 LIVEKIT_API_KEY=k
Environment=LIVEKIT_API_SECRET=0123456789abcdef0123456789abcdef
Environment=CHAT_TOKEN_SECRET=${secret}
Environment=TWO_FACTOR_KEY=${secret}
ExecStart=/usr/local/lib/switch-tv/bin/controld
Restart=always
RestartSec=2
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
`,
  );
  await long(
    "home",
    "apt-get -qq update && DEBIAN_FRONTEND=noninteractive apt-get -qq install -y postgresql curl >/dev/null",
  );
  run("tar", "-C", stage, "--owner=0", "--group=0", "-czf", file("home.tgz"), ".");
  ssh("home", "tar -C / --no-overwrite-dir -xz", readFileSync(file("home.tgz")));
  ssh(
    "home",
    "systemctl daemon-reload && systemctl enable --now switch-tv-{nats,chat,chat-gateway,control}",
  );
}

/** Makes accounts, each signed in with the session `<name>-session`. */
function signUp(roles) {
  const statements = Object.entries(roles).map(([name, role]) => {
    const hash = createHash("sha256").update(`${name}-session`).digest("hex");
    return `WITH u AS (INSERT INTO users (email, name, password_hash, role, email_verified_at)
      VALUES ('${name}@zaal.test', '${name}', '', '${role}', now()) RETURNING id)
      INSERT INTO sessions (token_hash, user_id, expires_at)
      SELECT '\\x${hash}', id, now() + interval '1 day' FROM u;`;
  });
  ssh("home", "cd / && runuser -u postgres -- psql -q -v ON_ERROR_STOP=1", statements.join("\n"));
}

before(async () => {
  run("ip", "link", "set", "lo", "up");
  run("ip", "link", "add", "br0", "type", "bridge");
  run("ip", "addr", "add", `${here}/24`, "dev", "br0");
  run("ip", "link", "set", "br0", "up");
  const names = `${here} acme.test ${mirror}\n${addresses["chat-1"]} ${host}\n`;
  writeFileSync(
    file("hosts"),
    `127.0.0.1 localhost\n${here} acme.test\n${addresses["chat-1"]} ${host}\n`,
  );
  run("mount", "--bind", file("hosts"), "/etc/hosts");
  const outside = process.env.REMOTE_TEST_INSIDE;
  const tunnel = net.createServer((client) => pipe(client, net.connect(outside)));
  tunnel.listen(443, here).unref();
  await startAcme();

  // The machines, as they come from a provider: root's SSH key and an address.
  run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", file("ssh"));
  boot("chat-1", "vm1", "52:54:00:00:00:01");
  boot("home", "vm2", "52:54:00:00:00:02");
  for (const name of ["chat-1", "home"]) {
    await until(name, () => spawnSync("ssh", [...sshArgs(name), "true"]).status === 0, 120);
    // What public DNS and public certificate authorities are to real servers.
    ssh(name, "cat >>/etc/hosts", names);
    ssh(name, "cat >>/etc/ssl/certs/ca-certificates.crt", readFileSync(file("ca.crt")));
  }
  ssh(
    "chat-1",
    "mkdir -p /etc/systemd/system/switch-tv-chat-cert.service.d && cat >/etc/systemd/system/switch-tv-chat-cert.service.d/test.conf",
    "[Service]\nEnvironment=LEGO_SERVER=https://acme.test:14000/dir\nEnvironmentFile=-/etc/test-renew\n",
  );
  // The owner's own way into the rented server.
  ssh("home", "umask 077 && cat >/root/.ssh/id_ed25519", readFileSync(file("ssh")));
  ssh("home", "cat >/root/.ssh/config", "StrictHostKeyChecking accept-new\n");
  await installHome();
  const forward = [4701, 4705].flatMap((port) => ["-L", `${port}:127.0.0.1:${port}`]);
  start("ssh", ["-N", ...forward, ...sshArgs("home")]);
  const answers = () =>
    plainFetch("http://127.0.0.1:4701/healthz").then(
      (r) => r.ok,
      () => false,
    );
  await until("controld", answers, 180);
  signUp({ streamer: "streamer", mod: "moderator", ada: "viewer", bob: "viewer" });
});
after(async () => {
  for (const { leave } of viewers) leave();
  for (const child of children) child.kill("SIGKILL");
  rmSync(work, { recursive: true });
});

test("turning it on changes nothing for viewers at home", async (t) => {
  const [ada, guest] = [await join("ada"), await join()];
  await ada.rpc("send", { text: "before" });
  t.diagnostic(await atHome("remote-home.sh on"));
  await heard(ada, guest);
  const later = await join();
  assert.deepEqual([ada.at, guest.at, later.at], [home, home, home]);
  assert.equal(later.history.messages[0].text, "before");
  for (const { leave } of [ada, guest, later]) leave();
});

test("one command makes a fresh machine a chat gateway", async (t) => {
  const began = Date.now();
  t.diagnostic(await atHome(`remote.sh deploy chat-1 ${host}`));
  t.diagnostic(`took ${((Date.now() - began) / 1000).toFixed(0)} s`);
  await listed(false);
  await atHome("remote.sh use chat-1");
  await listed();
});

test("only the ports a gateway needs are open", async () => {
  // Something that listens everywhere, so that only the firewall can stop it.
  ssh("chat-1", "systemd-run --quiet --unit=open-port python3 -m http.server 8000");
  /** `connect`, or `error` from a port that is let through but has no listener. */
  const answer = async (port) => {
    const socket = net.connect({ port, host: addresses["chat-1"] });
    const events = ["connect", "error"].map((event) =>
      once(socket, event).then(
        () => event,
        () => "error",
      ),
    );
    const first = await Promise.race([...events, sleep(2_000, "nothing")]);
    socket.destroy();
    return [port, first];
  };
  const answers = await Promise.all([22, 80, 443, 4768, 4769, 8000, 9105].map(answer));
  ssh("chat-1", "systemctl stop open-port");
  assert.deepEqual(Object.fromEntries(answers), {
    22: "connect",
    80: "error",
    443: "connect",
    4768: "nothing",
    4769: "nothing",
    8000: "nothing",
    9105: "nothing",
  });
  // Nor through the gateway's own port, and not from another site's page.
  for (const page of ["metrics", "health"]) assert.equal(status(`https://${host}/${page}`), "404");
  const upgrade = ["Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13"];
  const headers = [
    ...upgrade,
    "Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==",
    "Origin: https://other.example",
  ];
  const args = headers.flatMap((header) => ["-H", header]);
  assert.equal(status(...args, `https://${host}/connection/websocket`), "403");
});

test("the server holds no secret of the site, and its tunnel's login can do nothing else", () => {
  const found = ssh(
    "chat-1",
    `grep -rlE 'PRIVATE KEY|SECRET|${secret}' /etc/switch-tv /var/lib/switch-tv /usr/local/lib/switch-tv/gateway.sh || true`,
  );
  // Its own certificate's key and its ACME account's.
  for (const name of found.split("\n")) assert.match(name, /^\/var\/lib\/switch-tv\/acme\//);
  const login = (args) =>
    ssh(
      "home",
      `timeout 4 ssh -F none -i /etc/switch-tv/chat/remote/link-key -o BatchMode=yes -o ExitOnForwardFailure=yes -o UserKnownHostsFile=/etc/switch-tv/chat/remote/chat-1.known_hosts ${args} 2>&1; echo "status $?"`,
    );
  const user = `switch-chat-link@${host}`;
  assert.match(login(`${user} id`), /not available|nologin/);
  assert.doesNotMatch(login(`${user} id`), /uid=/);
  assert.match(login(`-N -R 127.0.0.1:9999:127.0.0.1:22 ${user}`), /forwarding failed/);
  assert.match(login(`-N -R 0.0.0.0:4768:127.0.0.1:22 ${user}`), /forwarding failed/);
  assert.match(login(`-W 127.0.0.1:9105 ${user}`), /prohibited|refused/);
  assert.match(login(`root@${host} id`), /Permission denied/);
});

test("viewers there get the messages, moderation and history of viewers at home", async () => {
  const [ada, bob, guest] = await crowd();
  const [streamer, mod] = [await join("streamer"), await join("mod")];
  assert.deepEqual([streamer.at, mod.at], [home, home]);
  const everyone = [ada, bob, guest, streamer, mod];
  await ada.rpc("send", { text: "from there" });
  await streamer.rpc("send", { text: "from home" });
  const { id } = await bob.rpc("send", { text: "unwanted" });
  await until("the messages", () => everyone.every((v) => texts(v).length >= 3), 10);
  await mod.rpc("delete", { id });
  await until(
    "the deletion",
    () => everyone.every((v) => v.heard.some((e) => e.type === "delete" && e.id === id)),
    10,
  );
  for (const { heard } of everyone) assert.deepEqual(heard, mod.heard);
  await assert.rejects(ada.rpc("delete", { id }), { code: 403 });
  const bobId = (await bob.rpc("history", {})).room.user_id;
  await mod.rpc("timeout", { user_id: bobId, seconds: 600 });
  await assert.rejects(bob.rpc("send", { text: "again" }), { message: /timed out/ });
  const [there, atHomeNow] = [await join(), await mod.rpc("history", {})];
  assert.deepEqual(there.history.messages, atHomeNow.messages);
  for (const { leave } of [...everyone, there]) leave();
});

test("a second run changes nothing that viewers notice", async () => {
  const people = await crowd();
  const [pid, joins] = [gatewayPid(), people.map((viewer) => viewer.joins.length)];
  // It starts the tunnel anew, which is back before the gateway gives up on it.
  assert.doesNotMatch(await atHome(`remote.sh deploy chat-1 ${host}`), /restarting/);
  await sleep(6_000);
  assert.equal(gatewayPid(), pid);
  assert.deepEqual(
    people.map((viewer) => viewer.joins.length),
    joins,
  );
  for (const { leave } of people) leave();
});

test("viewers of a lost gateway are back within 10 seconds, however it is lost", async (t) => {
  const link = "switch-tv-chat-link@chat-1";
  const cases = {
    "the gateway crashes": [
      () => ssh("chat-1", "systemctl kill -s KILL switch-tv-chat-gateway"),
      () => {},
    ],
    "the tunnel ends": [
      () => ssh("home", `systemctl stop ${link}`),
      () => ssh("home", `systemctl start ${link}`),
    ],
    "the tunnel hangs": [
      () => ssh("home", `systemctl kill -s STOP ${link}`),
      () => ssh("home", `systemctl kill -s KILL ${link}`),
    ],
    "the server vanishes": [
      () => machines["chat-1"].kill("SIGSTOP"),
      () => machines["chat-1"].kill("SIGCONT"),
    ],
  };
  for (const [what, [lose, restore]] of Object.entries(cases)) {
    const people = await crowd();
    const seconds = await backAfter(people, home, lose);
    t.diagnostic(`${what}: back after ${seconds.toFixed(1)} s`);
    assert.ok(seconds < 10, `${what}: ${seconds} s`);
    for (const { leave } of people) leave();
    await restore();
  }
});

test("a renewed certificate is served, and viewers go on", async () => {
  const people = await crowd();
  const serial = () =>
    run(
      "bash",
      "-c",
      `openssl s_client -connect ${host}:443 -servername ${host} </dev/null 2>/dev/null | openssl x509 -noout -serial || true`,
    );
  const before = serial();
  assert.match(before, /serial=/);
  // lego spreads renewals over some minutes otherwise.
  ssh("chat-1", "cat >/etc/test-renew", "LEGO_RENEW_FORCE=true\nLEGO_NO_RANDOM_SLEEP=true\n");
  const seconds = await backAfter(people, home, () =>
    ssh("chat-1", "systemctl start switch-tv-chat-cert"),
  );
  assert.ok(seconds < 15);
  await until(
    "the new certificate",
    () => serial().startsWith("serial=") && serial() !== before,
    30,
  );
  assert.match(
    ssh("chat-1", "systemctl list-timers switch-tv-chat-cert.timer --no-legend"),
    /cert\.timer/,
  );
  for (const { leave } of people) leave();
});

test("the machine comes back by itself after a reboot", async () => {
  const boot = "cat /proc/sys/kernel/random/boot_id";
  const old = ssh("chat-1", boot);
  spawnSync("ssh", [...sshArgs("chat-1"), "reboot"]);
  await until("the reboot", () => {
    const { status, stdout } = spawnSync("ssh", [...sshArgs("chat-1"), boot], { encoding: "utf8" });
    return status === 0 && stdout.trim() !== old;
  });
  const people = await crowd();
  for (const { leave } of people) leave();
  assert.match(ssh("chat-1", "nft list table inet switch_tv_chat"), /policy drop/);
  assert.equal(ssh("chat-1", "sysctl -n net.core.somaxconn"), "16384");
  assert.match(await atHome("remote.sh status chat-1"), /answers browsers +yes/);
});

test("revoking a server takes its viewers and its tunnel, and nobody else's", async (t) => {
  const people = await crowd();
  const mod = await join("mod");
  const joins = mod.joins.length;
  const seconds = await backAfter(people, home, () => atHome("remote.sh revoke chat-1"));
  t.diagnostic(`back after ${seconds.toFixed(1)} s`);
  assert.equal(mod.joins.length, joins);
  assert.equal(ssh("chat-1", "ss -Htln 'sport = :4768 or sport = :4769'"), "");
  await listed(false);
  for (const { leave } of [...people, mod]) leave();
});

test("uninstall leaves nothing, there or at home", async () => {
  await atHome("remote.sh uninstall chat-1");
  const left = (machine) =>
    ssh(
      machine,
      "bash -c 'shopt -s nullglob; echo /etc/switch-tv /var/lib/switch-tv /usr/local/lib/switch-tv /etc/systemd/system/switch-tv-*.{service,timer} /etc/ssh/sshd_config.d/switch-tv*; getent passwd switch-chat switch-chat-link; nft list tables | grep switch; pgrep -a centrifugo; true'",
    );
  assert.equal(
    left("chat-1").replace("/etc/switch-tv /var/lib/switch-tv /usr/local/lib/switch-tv", "").trim(),
    "",
  );
  assert.equal(
    ssh(
      "chat-1",
      "ls -d /etc/switch-tv /var/lib/switch-tv /usr/local/lib/switch-tv 2>/dev/null; true",
    ),
    "",
  );
  await atHome("remote-home.sh off");
  assert.equal(
    ssh(
      "home",
      "ls -d /etc/systemd/system/switch-tv-*.d/* /etc/systemd/system/switch-tv-chat-link* 2>/dev/null; true",
    ),
    "",
  );
  const answers = () =>
    plainFetch("http://127.0.0.1:4701/healthz").then(
      (r) => r.ok,
      () => false,
    );
  await until("controld", answers, 180);
  ssh("home", "until curl -fs -o /dev/null http://127.0.0.1:4706/healthz; do sleep 0.5; done");
  const ada = await join("ada");
  assert.equal(ada.at, home);
  await heard(ada, ada);
  ada.leave();
});
