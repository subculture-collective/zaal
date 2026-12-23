// remote.sh against a fresh Debian 13 machine: a virtual one, in a network of its own with
// a home relay and Pebble, a small ACME server that stands in for Let's Encrypt. Takes about
// 5 minutes. Not in CI. It needs KVM, qemu-system-x86_64, genisoimage, what `make e2e-tree`
// builds, and a directory with three downloads:
//
//   image.qcow2    debian-13-genericcloud-amd64.qcow2 from cloud.debian.org
//   pebble, pebble-challtestsrv    github.com/letsencrypt/pebble, linux-amd64
//
//   REMOTE_TEST_DIR=<directory> node --test deploy/relay/remote.e2e.mjs
//
// REMOTE_TEST_OLD names another checkout, with .tools/bin of another moq build. The first
// installation is from there then, and the upgrade is between the two builds.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { LocalTree, prepare, sign } from "./local-tree.mjs";

const files = process.env.REMOTE_TEST_DIR;
const mirror = "deb.debian.org";
if (!process.env.REMOTE_TEST_INSIDE) {
  // The machine's only way out of its network: to Debian's packages, through a socket file.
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

const root = fileURLToPath(new URL("../..", import.meta.url));
const broadcast = "test.hang";
const [here, there] = ["10.251.0.1", "10.251.0.2"];
const host = "eu-1.relay.test";
const work = mkdtempSync(path.join(files, "run-"));
const file = (name) => path.join(work, name);
const description = {
  home: `https://${here}:22040`,
  regions: [{ id: "eu", origin: { id: "eu-1", host } }],
};
const tree = new LocalTree(work, description);
const children = [];

const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8", stdio: "pipe" });
function start(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "ignore", "inherit"], ...options });
  children.push(child);
  return child;
}
const sshArgs = [
  ...["-F", "none", "-i", file("ssh"), "-o", `UserKnownHostsFile=${file("known_hosts")}`],
  ...["-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=3", "-o", "LogLevel=ERROR"],
  `root@${host}`,
];
const ssh = (command, input) =>
  execFileSync("ssh", [...sshArgs, command], { encoding: "utf8", input, stdio: "pipe" }).trim();

/** Runs remote.sh and returns what it printed. */
async function remote(command, checkout = root) {
  const args = [command, file("tree.json"), "eu-1", ...sshArgs];
  const keys = { RELAY_SIGNING_KEY: file("signing.jwk"), RELAY_PUBLIC_KEY: file("public.jwk") };
  const child = spawn(path.join(checkout, "deploy/relay/remote.sh"), args, {
    env: { ...process.env, ...keys },
    stdio: ["ignore", "pipe", "pipe"],
  });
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

/** What the relay's health endpoint answers, asked from outside as controld does. */
function health() {
  const url = `https://${host}:8443/health`;
  const args = ["-sS", "-m", "3", "--cacert", file("ca.crt"), "-w", "%{http_code}", url];
  const { stdout } = spawnSync("curl", args, { encoding: "utf8" });
  return { status: Number(stdout.slice(-3)), body: stdout.slice(0, -3).trim() };
}
async function until(what, ready, seconds = 60) {
  const deadline = Date.now() + seconds * 1000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}
const relayPid = () => ssh("pgrep -n -x moq-relay");
/** Each viewer's longest wait for a picture, and how often it joined. */
const waits = (viewers) =>
  viewers.map(({ media, joined }) => ({
    longest: Math.max(...media.slice(1).map(({ arrival }, i) => arrival - media[i].arrival)),
    last: media.at(-1)?.arrival,
    joins: joined.length,
  }));

before(async () => {
  run("ip", "link", "set", "lo", "up");
  run("ip", "tuntap", "add", "vm0", "mode", "tap");
  run("ip", "addr", "add", `${here}/24`, "dev", "vm0");
  run("ip", "link", "set", "vm0", "up");
  writeFileSync(file("hosts"), `127.0.0.1 localhost\n${here} acme.test\n${there} ${host}\n`);
  run("mount", "--bind", file("hosts"), "/etc/hosts");
  const outside = process.env.REMOTE_TEST_INSIDE;
  const tunnel = net.createServer((client) => pipe(client, net.connect(outside)));
  tunnel.listen(443, here).unref();
  writeFileSync(file("tree.json"), JSON.stringify(description));
  // Home's certificate only. The relay gets its own.
  prepare(work, { ...description, regions: [] });

  // Pebble resolves every name to the machine, and checks its port 80.
  const dns = ["-defaultIPv4", there, "-defaultIPv6", "", "-dnsserver", `${here}:8053`];
  const off = ["-http01", "", "-https01", "", "-tlsalpn01", "", "-doh", ""];
  start(path.join(files, "pebble-challtestsrv"), [...dns, ...off, "-management", `${here}:8055`]);
  const issue = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  run(
    ...["openssl", "req", "-x509", "-CA", file("ca.crt"), "-CAkey", file("ca.key"), ...issue],
    ...["-days", "10", "-subj", "/CN=acme", "-addext", "subjectAltName=DNS:acme.test"],
    ...["-addext", "basicConstraints=critical,CA:FALSE"],
    ...["-keyout", file("acme.key"), "-out", file("acme.crt")],
  );
  const pebble = {
    listenAddress: `${here}:14000`,
    managementListenAddress: `${here}:15000`,
    certificate: file("acme.crt"),
    privateKey: file("acme.key"),
    httpPort: 80,
    tlsPort: 443,
  };
  writeFileSync(file("pebble.json"), JSON.stringify({ pebble }));
  start(
    path.join(files, "pebble"),
    ["-config", file("pebble.json"), "-dnsserver", `${here}:8053`],
    { env: { ...process.env, PEBBLE_VA_NOSLEEP: "1" } },
  );
  const acmeRoot = "https://acme.test:15000/roots/0";
  await until("Pebble", () => {
    const { status, stdout } = spawnSync("curl", ["-fsS", "--cacert", file("ca.crt"), acmeRoot]);
    if (status === 0) appendFileSync(file("ca.crt"), stdout);
    return status === 0;
  });

  // The machine, as it comes from a provider: root's SSH key and an address.
  run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", file("ssh"));
  const key = run("cat", file("ssh.pub")).trim();
  mkdirSync(file("seed"));
  writeFileSync(file("seed/meta-data"), "instance-id: relay-test\nlocal-hostname: eu-1\n");
  writeFileSync(
    file("seed/user-data"),
    `#cloud-config\ndisable_root: false\nusers:\n  - name: root\n    ssh_authorized_keys: ["${key}"]\n`,
  );
  writeFileSync(
    file("seed/network-config"),
    `version: 2\nethernets:\n  nic:\n    match: {name: "e*"}\n    addresses: [${there}/24]\n    gateway4: ${here}\n`,
  );
  const seed = ["user-data", "meta-data", "network-config"].map((name) => file(`seed/${name}`));
  run("genisoimage", "-quiet", "-V", "cidata", "-J", "-r", "-o", file("seed.iso"), ...seed);
  const image = path.join(files, "image.qcow2");
  run("qemu-img", "create", "-q", "-f", "qcow2", "-b", image, "-F", "qcow2", file("disk"), "8G");
  start("qemu-system-x86_64", [
    ...["-accel", "kvm", "-cpu", "host", "-smp", "2", "-m", "2048", "-display", "none"],
    ...["-drive", `file=${file("disk")},if=virtio`, "-cdrom", file("seed.iso")],
    ...["-netdev", "tap,id=net,ifname=vm0,script=no,downscript=no"],
    ...["-device", "virtio-net-pci,netdev=net", "-serial", `file:${file("console.log")}`],
  ]);
  await until("the machine", () => spawnSync("ssh", [...sshArgs, "true"]).status === 0, 120);

  // What public DNS and public certificate authorities are to a real server.
  ssh(`printf '%s\\n' '${here} acme.test ${mirror}' '${there} ${host}' >>/etc/hosts`);
  ssh("cat >>/etc/ssl/certs/ca-certificates.crt", run("cat", file("ca.crt")));
  ssh(
    "mkdir -p /etc/systemd/system/switch-tv-relay-cert.service.d && cat >/etc/systemd/system/switch-tv-relay-cert.service.d/test.conf",
    "[Service]\nEnvironment=LEGO_SERVER=https://acme.test:14000/dir\nEnvironmentFile=-/etc/test-renew\n",
  );
  await tree.start("home");
  tree.publish(broadcast);
});
after(async () => {
  await tree.stopAll();
  for (const child of children) child.kill();
  rmSync(work, { recursive: true });
});

test("one command makes a fresh machine a relay", async (t) => {
  const began = Date.now();
  t.diagnostic(await remote("deploy", process.env.REMOTE_TEST_OLD));
  t.diagnostic(`took ${((Date.now() - began) / 1000).toFixed(0)} s`);
  assert.deepEqual(health(), { status: 200, body: "ok" });

  const [viewer] = await tree.watch(["eu-1"], { broadcast, ms: 4_000 });
  assert.ok(viewer.media.length > 60, `${viewer.media.length} pictures in 4 s`);
  const get = (page) =>
    run("curl", "-sS", "--cacert", file("ca.crt"), "-w", "%{http_code}", `https://${host}/${page}`);
  assert.match(get("announced"), /401$/);
  const token = sign(work, { publish: "outside.hang" });
  assert.match(get(`announced?jwt=${token}`), /401$/);
});

test("only the ports a relay needs are open", async () => {
  // Something that listens everywhere, so that only the firewall can stop it.
  ssh("systemd-run --quiet --unit=open-port python3 -m http.server 8000");
  /** `connect`, or `error` from a port that is let through but has no listener. */
  const answer = async (port) => {
    const socket = net.connect({ port, host: there });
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
  const answers = await Promise.all([22, 80, 443, 4440, 8000, 8443, 9101].map(answer));
  ssh("systemctl stop open-port");
  assert.deepEqual(Object.fromEntries(answers), {
    22: "connect",
    80: "error",
    443: "connect",
    4440: "nothing",
    8000: "nothing",
    8443: "connect",
    9101: "nothing",
  });
});

test("the server has no signing key, and the command line shows no secret", () => {
  assert.equal(ssh(`grep -rlE '"d" *:' /etc/switch-tv /var/lib/switch-tv || true`), "");
  const key = JSON.parse(ssh("cat /etc/switch-tv/relay-auth/public.jwk"));
  assert.deepEqual(key.scope, { subscribe: ["**"] });
});

test("a second run changes nothing that viewers notice", async (t) => {
  const pid = relayPid();
  const watching = tree.watch(["eu-1", "eu-1"], { broadcast, count: 5, ms: 40_000 });
  await sleep(2_000);
  const output = await remote("deploy", process.env.REMOTE_TEST_OLD);
  assert.doesNotMatch(output, /restarting/);
  assert.equal(relayPid(), pid);
  const viewers = waits(await watching);
  t.diagnostic(JSON.stringify(viewers[0]));
  for (const { longest, joins } of viewers) assert.ok(joins === 1 && longest < 500);
});

test("a new build takes over without a gap", async (t) => {
  // Viewers that ignore the relay's request to reconnect, and join again once it is gone.
  const watching = tree.watch(["eu-1", "eu-1"], { broadcast, count: 5, ms: 60_000 });
  await sleep(2_000);
  const pid = relayPid();
  if (!process.env.REMOTE_TEST_OLD) ssh("echo >>/usr/local/lib/switch-tv/bin/moq-relay");
  const output = await remote("deploy");
  t.diagnostic(output);
  assert.match(output, /restarting switch-tv-relay$/m);
  const began = Date.now();
  const viewers = waits(await watching);
  t.diagnostic(JSON.stringify(viewers));
  for (const { longest, last } of viewers) {
    assert.ok(longest < 3_000);
    assert.ok(last > began, "no picture after the upgrade");
  }
  assert.notEqual(relayPid(), pid);
  assert.equal(ssh("pgrep -c -x moq-relay"), "2", "the stand-in and one relay");
  assert.equal(health().status, 200);
});

test("a renewed certificate is served without a restart", async () => {
  const served = (port) =>
    run(
      "bash",
      "-c",
      `openssl s_client -connect ${host}:${port} -servername ${host} </dev/null 2>/dev/null | openssl x509 -noout -serial`,
    );
  const [before, pid] = [[served(443), served(8443)], relayPid()];
  assert.equal(before[0], before[1]);
  // lego spreads renewals over some minutes otherwise.
  ssh("cat >/etc/test-renew", "LEGO_RENEW_FORCE=true\nLEGO_NO_RANDOM_SLEEP=true\n");
  ssh("systemctl start switch-tv-relay-cert");
  await until("the new certificate", () => served(443) !== before[0], 30);
  assert.equal(served(8443), served(443));
  assert.equal(relayPid(), pid);
  assert.match(ssh("systemctl list-timers switch-tv-relay-cert.timer --no-legend"), /cert\.timer/);
});

test("the relay is unhealthy exactly while it has no way home", async () => {
  await tree.stop("home");
  await until("503", () => health().status === 503, 30);
  assert.match(health().body, /no link to the home relay/);
  await tree.start("home");
  await until("200", () => health().status === 200, 60);
});

test("the machine comes back by itself after a reboot", async () => {
  const boot = "cat /proc/sys/kernel/random/boot_id";
  const old = ssh(boot);
  spawnSync("ssh", [...sshArgs, "reboot"]);
  await until("the reboot", () => {
    const { status, stdout } = spawnSync("ssh", [...sshArgs, boot], { encoding: "utf8" });
    return status === 0 && stdout.trim() !== old;
  });
  await until("200", () => health().status === 200);
  assert.match(ssh("nft list table inet switch_tv_relay"), /policy drop/);
});

test("uninstall leaves nothing", async () => {
  await remote("uninstall");
  const left = ssh(
    "ls -d /etc/switch-tv /var/lib/switch-tv /usr/local/lib/switch-tv /etc/systemd/system/switch-tv-*.{service,timer} 2>/dev/null; " +
      "getent passwd switch-relay; nft list tables | grep switch; pgrep -a moq; true",
  );
  assert.equal(left, "");
});
