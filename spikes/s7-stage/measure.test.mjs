import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("failed Stage navigation keeps join tokens out of diagnostics", () => {
  // Chromium blocks port 1 before making a connection.
  const tokens = ["dummy-guest-a", "dummy-guest-b", "dummy-compositor"];
  const run = spawnSync(
    process.execPath,
    ["measure.mjs", "--page", "http://127.0.0.1:1/", "--lk", "ws://127.0.0.1:1", "--whip", "http://127.0.0.1:1"],
    { cwd: new URL(".", import.meta.url), input: tokens.join(","), encoding: "utf8", timeout: 15000 },
  );
  assert.ifError(run.error);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /page.goto: net::ERR_UNSAFE_PORT/);
  const output = run.stdout + run.stderr;
  assert.doesNotMatch(output, /[?&]token=/);
  for (const token of tokens) assert.ok(!output.includes(token));
});
