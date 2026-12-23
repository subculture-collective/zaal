// Fails the edge relay that every viewer is on. The relays are deploy/relay/local-tree.mjs's:
// home, a region's origin and its two edges. Most viewers are the load test's; a few are real
// players in Chromium, which decide for themselves whether the relay is lost or slow and move.
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadavg } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { LocalTree, localTree, prepare, sign } from "../../deploy/relay/local-tree.mjs";
import { watchInBrowsers } from "../load/browsers.mjs";
import { newPictures, pictureImpact } from "./impact.mjs";
import { serveWeb } from "./web.mjs";

const broadcast = "chaos.hang";
const relays = ["home", "eu-origin", "eu-1", "eu-2"];
/** For Chromium to start, Vite to bundle the player, and everyone to join. */
const SETTLE_MS = 20_000;
/**
 * What an overloaded relay keeps of the processor time it was using, one after the other. A relay
 * with less of it sends more at a time, so how much it can do without differs between machines.
 */
const STARVED = [0.25, 0.19, 0.14, 0.1, 0.07];
const STARVE_STEP_MS = 3_000;
/** Nothing listens there: what counts is whether a player gives up on MoQ and asks for it. */
const hlsUrl = "http://127.0.0.1:1/never/index.m3u8";

const failures = {
  relay: {
    fails: "an edge relay is killed (SIGKILL)",
    fail: (pid) => process.kill(pid, "SIGKILL"),
  },
  "relay-frozen": {
    fails: "an edge relay stops running and keeps its connections (SIGSTOP)",
    fail: (pid) => process.kill(pid, "SIGSTOP"),
  },
  "relay-overloaded": {
    fails: `an edge relay gets ${STARVED[0] * 100}% of the processor time it was using, then less`,
    fail: starve,
    slows: true,
  },
};

export async function failRelay(name, { viewers, players, seconds, slow, port, dir }) {
  const { fails, fail, slows } = failures[name];
  const description = localTree(port);
  prepare(dir, description);
  const tree = new LocalTree(dir, description);
  const webPort = port + 7;
  let stopWeb;
  try {
    for (const id of relays) await tree.start(id);
    tree.publish(broadcast);
    stopWeb = await serveWeb(webPort, path.join(dir, "logs/web.log"));

    const from = Date.now();
    const failAt = from + SETTLE_MS;
    const until = failAt + seconds * 1000;
    const token = sign(dir, { subscribe: broadcast });
    const view = {
      tier: "moq",
      relays: ["eu-1", "eu-2"].map((id) => ({ relay: id, url: `${tree.url(id)}?jwt=${token}` })),
      // Longer than the player waits for the next relay.
      moveMs: slow ? 6_000 : 0,
      broadcast,
      hlsUrl,
    };
    const { publicKey } = new X509Certificate(readFileSync(tree.file("relay.crt")));
    const spki = publicKey.export({ type: "spki", format: "der" });
    const pin = createHash("sha256").update(spki).digest("base64");
    const watching = Promise.all([
      watchInBrowsers(`http://127.0.0.1:${webPort}`, Array(players).fill(view), {
        from,
        until,
        args: [`--ignore-certificate-errors-spki-list=${pin}`],
      }),
      // A relay that dies takes its viewers' second try too, when recovery is to fail. On one
      // that is only slow they stay, so that it gets no better and only leaving it helps.
      tree.watch(slows ? ["eu-1"] : ["eu-1", slow ? "eu-1" : "eu-2"], {
        broadcast,
        count: viewers,
        ms: until - from,
      }),
    ]);
    // It may fail long before it is awaited below.
    watching.catch(() => {});
    await sleep(failAt - Date.now());
    const load = loadavg()[0];
    const killedAt = Date.now();
    const { failedAt = killedAt, ...detail } = await fail(tree.pid("eu-1"));
    const [browsers, headless] = await watching;

    const row = (who, times, more) => {
      const late = times.filter(
        (seen) => !seen.some((at) => at > failedAt - 2_000 && at < failedAt),
      );
      if (late.length > 0) {
        throw new Error(
          `${late.length} of ${times.length} ${who} had no picture before the failure`,
        );
      }
      const impact = times.map((seen) => pictureImpact(seen, failedAt, until));
      return {
        failure: name,
        fails,
        who,
        load,
        // A slowed relay's viewers play on until it has fallen behind.
        recoveredMs: impact.map((v) => v.recoveredMs - (slows ? (v.stalls[0]?.after ?? 0) : 0)),
        stillMs: impact.map((v) => v.stillMs),
        stalls: impact.map((v) => v.stalls),
        ...more,
      };
    };
    const after = (events) => events.filter(({ at }) => at >= failedAt);
    const asked = browsers.filter((b) => b.hlsAsks.some((at) => at >= failedAt)).length;
    const played = row(
      "players in Chromium",
      browsers.map((b) => b.shown.map(([at]) => at)),
      {
        // 0.5 s until a picture counts as stalled, 1.5 s for the relay to answer, up to 3 s so
        // that not everybody asks for another relay at once, and the plan's 1.5 s to start.
        limit: { share: 1, recoveredMs: slows ? 5_000 : 6_500 },
        detail: {
          ...detail,
          moves: browsers.map((b) =>
            after(b.moves).map(({ at, ...move }) => ({ after: at - failedAt, ...move })),
          ),
          hlsAsks: browsers.map((b) =>
            b.hlsAsks.filter((at) => at >= failedAt).map((at) => at - failedAt),
          ),
        },
      },
    );
    // A run in which the slowed relay disturbs nobody says nothing.
    if (slows && played.recoveredMs.every((ms) => ms === 0)) {
      throw new Error("the slow relay stopped no player's picture");
    }
    const moved = browsers.filter((b) => after(b.moves).some((move) => move.to === "eu-2")).length;
    played.problems = [];
    if (asked > 0) played.problems.push(`${asked} of ${players} players asked for LL-HLS`);
    // Not every player need notice that a relay is slow.
    if (moved < (slows ? 1 : players)) {
      played.problems.push(`${players - moved} of ${players} players did not move`);
    }
    if (slows) return [played];
    const synthetic = headless.map((viewer) => newPictures(viewer.media));
    return [
      played,
      row("synthetic viewers", synthetic, {
        // They leave a relay after 2 s without a picture, and have the plan's 1.5 s to start.
        limit: { share: 0.95, recoveredMs: 3_500 },
        detail: {
          joins: headless.map((v) => v.joined.filter(({ at }) => at >= failedAt).length),
        },
      }),
    ];
  } finally {
    await tree.stopAll();
    stopWeb?.();
  }
}

/**
 * Leaves process `pid` less and less of the processor time it has been using, by moving it to a
 * control group of its own with a quota. It takes a systemd user session.
 */
async function starve(pid) {
  const used = () => {
    // User and system time, in hundredths of a second; the second field may hold spaces.
    const fields = readFileSync(`/proc/${pid}/stat`, "utf8")
      .replace(/^.*\) /, "")
      .split(" ");
    return Number(fields[11]) + Number(fields[12]);
  };
  const before = used();
  await sleep(2_000);
  const cpus = (used() - before) / 200;
  const unit = `zaal-chaos-${pid}.scope`;
  const manager = ["org.freedesktop.systemd1", "/org/freedesktop/systemd1"];
  const busctl = (...call) =>
    execFileSync(
      "busctl",
      ["--user", "call", ...manager, "org.freedesktop.systemd1.Manager", ...call],
      { stdio: "pipe" },
    );
  const quota = (share) => ["CPUQuotaPerSecUSec", "t", `${Math.round(cpus * share * 1e6)}`];
  const [first, ...then] = STARVED;
  const start = ["StartTransientUnit", "ssa(sv)a(sa(sv))", unit, "fail"];
  busctl(...start, "2", "PIDs", "au", "1", `${pid}`, ...quota(first), "0");
  for (const [i, share] of then.entries()) {
    const less = () => {
      try {
        busctl("SetUnitProperties", "sba(sv)", unit, "true", "1", ...quota(share));
      } catch {
        // The relay has been stopped, and its unit went with it.
      }
    };
    setTimeout(less, (i + 1) * STARVE_STEP_MS).unref();
  }
  return { failedAt: Date.now(), cpusBefore: cpus };
}
