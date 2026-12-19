import assert from "node:assert/strict";
import { test } from "node:test";
import { accountSections, deskSections, ownsChannel, sectionFromHash } from "./sections.ts";

const ids = (role: string) => accountSections(role).map((section) => section.id);

test("every account has Profile, Security and Preferences, and only a streamer or admin has channel sections", () => {
  const viewer = ["profile", "security", "preferences"];
  const owner = [...viewer, "channel", "chat", "points", "deck"];
  assert.deepEqual(ids("viewer"), viewer);
  assert.deepEqual(ids("moderator"), viewer);
  assert.deepEqual(ids("streamer"), owner);
  assert.deepEqual(ids("admin"), owner);
  assert.equal(ownsChannel("viewer"), false);
  assert.equal(ownsChannel("streamer"), true);
});

test("a fragment opens its own section", () => {
  for (const sections of [accountSections("streamer"), deskSections])
    for (const { id } of sections) assert.equal(sectionFromHash(`#${id}`, sections), id);
});

test("no fragment, an unknown one or a section the viewer lacks opens the first", () => {
  const viewer = accountSections("viewer");
  for (const hash of ["", "#", "#nothing", "#channel", "#Security", "#security=x"])
    assert.equal(sectionFromHash(hash, viewer), "profile");
  assert.equal(sectionFromHash("", deskSections), "live");
});

test("a link to the saved shelves opens the link deck", () => {
  assert.equal(sectionFromHash("#shelves", deskSections), "deck");
});

test("each page lists a group's sections together", () => {
  for (const sections of [accountSections("streamer"), deskSections]) {
    const runs = sections.map((s) => s.group).filter((group, i, all) => group !== all[i - 1]);
    assert.equal(runs.length, new Set(runs).size);
  }
});
