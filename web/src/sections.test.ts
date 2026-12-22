import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accountSections,
  deskAddress,
  deskSections,
  ownsChannel,
  sectionFromHash,
} from "./sections.ts";

const pages = deskSections.filter((section) => !section.href);

test("the account page has only the personal sections, for every role", () => {
  assert.deepEqual(
    accountSections.map((section) => section.id),
    ["profile", "security", "preferences"],
  );
  assert.equal(ownsChannel("viewer"), false);
  assert.equal(ownsChannel("moderator"), false);
  assert.equal(ownsChannel("streamer"), true);
  assert.equal(ownsChannel("admin"), true);
});

test("the desk lists its groups in order", () => {
  const groups = [...new Set(deskSections.map((section) => section.group))];
  assert.deepEqual(groups, ["Stream", "Audience", "Content", "Moderation", "Settings", "Output"]);
});

test("a fragment opens its own section", () => {
  for (const sections of [accountSections, pages])
    for (const { id } of sections) assert.equal(sectionFromHash(`#${id}`, sections), id);
});

test("no fragment, an unknown one or a section the viewer lacks opens the first", () => {
  for (const hash of ["", "#", "#nothing", "#channel", "#Security", "#security=x"])
    assert.equal(sectionFromHash(hash, accountSections), "profile");
  assert.equal(sectionFromHash("", deskSections), "live");
});

test("a section that is a page of its own never opens as a panel", () => {
  const moderation = deskSections.find((section) => section.id === "moderation");
  assert.equal(moderation?.href, "/moderate");
  assert.equal(sectionFromHash("#moderation", deskSections), "live");
});

test("the Stream group links to the streamer's Stage page", () => {
  const stage = deskSections.find((section) => section.id === "stage");
  assert.equal(stage?.group, "Stream");
  assert.equal(stage?.href, "/stage.html");
});

test("a link to the saved shelves opens the link deck", () => {
  assert.equal(sectionFromHash("#shelves", deskSections), "deck");
});

test("the channel sections of the account page move to the desk with their fragment", () => {
  for (const name of ["channel", "chat", "points", "deck"]) {
    assert.equal(deskAddress(`#${name}`), `/desk#${name}`);
    assert.equal(sectionFromHash(`#${name}`, deskSections), name);
  }
  // The personal sections, emailed links and anything else stay on the account page.
  for (const hash of ["", "#profile", "#security", "#preferences", "#verify=x", "#live"])
    assert.equal(deskAddress(hash), undefined);
});

test("each page lists a group's sections together", () => {
  for (const sections of [accountSections, deskSections]) {
    const runs = sections.map((s) => s.group).filter((group, i, all) => group !== all[i - 1]);
    assert.equal(runs.length, new Set(runs).size);
  }
});
