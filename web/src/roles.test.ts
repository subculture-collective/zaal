import assert from "node:assert/strict";
import { test } from "node:test";
import { type Grant, people } from "./roles.ts";

const grant = (name: string, role: Grant["role"], changed_at: string | null): Grant => ({
  name,
  role,
  changed_at,
  can_triage: false,
  can_set_now_playing: false,
  can_curate: false,
});

const grants = [
  grant("ana", "helper", "2026-02-01T10:00:00Z"),
  grant("ana", "vip", null),
  grant("ben", "moderator", null),
];

test("a person with two roles has one row, dated by the latest recorded change", () => {
  const rows = people(grants);
  assert.deepEqual(
    rows.map((row) => [row.name, row.grants.map((g) => g.role), row.changed_at]),
    [
      ["ana", ["helper", "vip"], "2026-02-01T10:00:00Z"],
      ["ben", ["moderator"], null],
    ],
  );
});

test("a filter keeps those who hold the role, with all their roles", () => {
  const rows = people(grants, "vip");
  assert.deepEqual(
    rows.map((row) => [row.name, row.grants.length]),
    [["ana", 2]],
  );
});
