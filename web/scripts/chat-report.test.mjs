import assert from "node:assert/strict";
import test from "node:test";
import { report } from "./chat-report.mjs";

test("live receipt, exact hour boundary, reconnect and partial final hour", () => {
  const rows = [];
  const update = report(100, (row) => rows.push(row));
  update(110, true);
  update(200, { type: "delete" });
  update(300, {
    type: "batch",
    dropped: 4,
    messages: [180, 290, 250].map((received_at_ms) => ({
      received_at_ms,
      text: "private",
      user_id: "secret",
    })),
  });
  update(400, false);
  update(3600100, true);
  update(3600100, { type: "batch", messages: [{ received_at_ms: 3600105 }] });
  update(10800110, "stop");
  assert.deepEqual(rows[0], {
    from: "1970-01-01T00:00:00.100Z",
    to: "1970-01-01T01:00:00.100Z",
    subscribedMs: 290,
    count: 3,
    dropped: 4,
    p50Ms: 50,
    p95Ms: 120,
    p99Ms: 120,
  });
  assert.deepEqual(
    rows.slice(1).map((r) => [r.count, r.subscribedMs, r.p95Ms, r.dropped]),
    [
      [1, 3600000, -5, 0],
      [0, 3600000, null, 0],
      [0, 10, null, 0],
    ],
  );
});
