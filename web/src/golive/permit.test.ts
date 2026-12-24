import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../account-api.ts";
import { type Grant, isLiveAlready, Permit } from "./permit.ts";

const grant = (part: Partial<Grant> = {}): Grant => ({
  broadcast: "ann.hang",
  session: "S",
  relay_url: "https://relay.example",
  token: "first",
  expires_in: 300,
  server_time: new Date().toISOString(),
  ...part,
});

/** A server that gives `answers` one after the other: a grant, or an error to throw. */
function server(...answers: (Grant | Error)[]) {
  const asked: unknown[] = [];
  const ask = async (_method: string, _path: string, body: unknown) => {
    asked.push(body);
    const answer = answers.shift();
    if (!answer) throw new Error("not expected");
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { ask, asked };
}

test("a token is renewed at three quarters of its life, by the stream's own session", async () => {
  const { ask, asked } = server(grant(), grant({ token: "second" }));
  const permit = await Permit.request(false, ask);
  const start = performance.now();
  assert.equal(await permit.keep(start + 200_000), false);
  assert.equal(await permit.keep(start + 226_000), true);
  assert.equal(permit.token, "second");
  assert.deepEqual(asked, [{ take_over: false }, { session: "S" }]);
});

test("a channel that is live already is a choice, not an error like the others", async () => {
  const { ask, asked } = server(new ApiError("live", 409), grant());
  await assert.rejects(Permit.request(false, ask), isLiveAlready);
  await Permit.request(true, ask);
  assert.deepEqual(asked[1], { take_over: true });
  assert.equal(isLiveAlready(new ApiError("no slot", 403)), false);
});

test("a server that cannot be reached is asked again; a refusal is final", async () => {
  const { ask, asked } = server(
    grant(),
    new TypeError("Failed to fetch"),
    new ApiError("busy", 503),
    new ApiError("Sign in first.", 401),
  );
  const permit = await Permit.request(false, ask);
  const due = performance.now() + 226_000;
  await permit.keep(due);
  assert.equal(await permit.keep(due + 500), false);
  assert.equal(asked.length, 2);
  await permit.keep(due + 1_100);
  assert.equal(permit.refused, undefined);
  assert.equal(permit.token, "first");
  await permit.keep(due + 4_000);
  assert.match(permit.refused ?? "", /You signed out/);
  await permit.keep(due + 60_000);
  assert.equal(asked.length, 4);
});

test("a new account name ends the stream, which stays under the old one", async () => {
  const { ask } = server(grant(), grant({ broadcast: "bea.hang", token: "second" }));
  const permit = await Permit.request(false, ask);
  assert.equal(await permit.keep(performance.now() + 226_000), false);
  assert.match(permit.refused ?? "", /name changed/);
});

test("a new connection gets the token at hand, or a new one after the relay refused it", async () => {
  const { ask, asked } = server(grant(), grant({ token: "second" }), new TypeError("offline"));
  const permit = await Permit.request(false, ask);
  assert.equal(await permit.fresh(), "first");
  assert.equal(asked.length, 1);
  permit.expire();
  assert.equal(await permit.fresh(), "second");
  assert.equal(await permit.fresh(), "second");
  permit.expire();
  await assert.rejects(permit.fresh());
});

test("a wrong clock is measured against the server's", async () => {
  const { ask } = server(grant({ server_time: new Date(Date.now() - 90_000).toISOString() }));
  const { clockAhead } = await Permit.request(false, ask);
  assert.ok(Math.abs(clockAhead - 90_000) < 1_000);
});
