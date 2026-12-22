import assert from "node:assert/strict";
import { test } from "node:test";
import { type Figures, gaps, gone, rows, span } from "./moderation-figures.ts";
import type { StreamTotals } from "./stream-summary.ts";

const none = { deleted: 0, warns: 0, timeouts: 0, bans: 0, terms: 0, settings: 0 };
const figures = (more: Partial<Figures> = {}): Figures => ({
  total: none,
  moderators: [],
  automatic: none,
  kept_from_ms: 1000,
  ...more,
});
const day = 86_400_000;

test("a stream covers its start and its end, a range the days before now", () => {
  const stream = {
    id: 4,
    started_at: "2026-10-20T18:00:00Z",
    ended_at: "2026-10-20T20:00:00Z",
  } as StreamTotals;
  assert.deepEqual(span("stream:4", [stream], 0), {
    from: Date.parse(stream.started_at),
    to: Date.parse(stream.ended_at) + 1,
  });
  assert.deepEqual(span("days:30", [], 40 * day), { from: 10 * day, to: 40 * day + 1 });
});

test("a time the log no longer holds has no figures, not zeros", () => {
  const kept = figures({ kept_from_ms: 100 * day });
  assert.match(gone(kept, 99 * day), /only goes back to .*no figures/);
  assert.equal(gone(kept, 101 * day), "");
});

test("figures say what they leave out", () => {
  assert.deepEqual(gaps(figures({ kept_from_ms: 1000 }), 2000), []);
  // The two clocks may differ a little at the far end of the log.
  assert.deepEqual(gaps(figures({ kept_from_ms: 10 * day + 5 }), 10 * day), []);
  assert.match(gaps(figures({ kept_from_ms: 10 * day }), 5 * day)[0], /before that is not counted/);
  assert.match(gaps(figures({ counted_from_ms: 6 * day }), 5 * day)[0], /partial/);
  assert.match(gaps(figures({ terms_uncounted: true }), 2000)[0], /did not record how many terms/);
});

test("automatic actions are a row of their own, shown only if there were any", () => {
  const moderators = [{ ...none, bans: 1, id: "1", name: "mona" }];
  assert.deepEqual(rows(figures({ moderators })), moderators);
  const both = rows(figures({ moderators, automatic: { ...none, deleted: 2 } }));
  assert.deepEqual(
    both.map((row) => [row.name, row.deleted]),
    [
      ["mona", 0],
      ["Automatic", 2],
    ],
  );
});
