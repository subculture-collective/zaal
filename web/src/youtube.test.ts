import assert from "node:assert/strict";
import { test } from "node:test";
import { isSending, linkOutcome, type Upload, uploadNote, type YouTube } from "./youtube.ts";

const upload = (state: Upload["state"], more: Partial<Upload> = {}): Upload => ({
  state,
  percent: 0,
  ...more,
});

test("says where an upload is", () => {
  assert.equal(uploadNote(upload("waiting")), "Waiting to be sent to YouTube.");
  assert.equal(uploadNote(upload("waiting", { note: "The daily limit." })), "The daily limit.");
  assert.equal(uploadNote(upload("uploading", { percent: 45 })), "Sending to YouTube, 45%.");
  assert.equal(uploadNote(upload("done")), "On YouTube.");
  assert.equal(uploadNote(upload("done", { note: "Too late." })), "Too late.");
  assert.equal(uploadNote(upload("failed", { note: "No." })), "Not on YouTube. No.");
  assert.equal(uploadNote(upload("failed")), "Not on YouTube.");
});

test("asks again only while something is under way", () => {
  const settings = (...states: Upload["state"][]): YouTube => ({
    available: true,
    channel: null,
    auto: false,
    privacy: "private",
    uploads: Object.fromEntries(states.map((state, i) => [i, upload(state)])),
  });
  assert.equal(isSending(settings()), false);
  assert.equal(isSending(settings("done", "failed")), false);
  for (const state of ["waiting", "uploading", "processing"] as const)
    assert.equal(isSending(settings("done", state)), true, state);
});

test("only one outcome is a link", () => {
  assert.equal(linkOutcome("linked").linked, true);
  for (const outcome of ["refused", "scopes", "no-channel", "expired", "failed", "", "<b>"])
    assert.equal(linkOutcome(outcome).linked, false, outcome);
  assert.match(linkOutcome("scopes").text, /allow both/);
});
