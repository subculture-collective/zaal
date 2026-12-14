import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Click,
  type Dialog,
  emailSent,
  forgetsFollow,
  opensDialog,
  reasonLine,
  reduce,
  resetSent,
  showsTabs,
  start,
  tabOf,
  tabTarget,
} from "./auth-dialog.ts";

const follow = { kind: "follow", name: "Alice" } as const;
const plain: Click = {
  button: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
};

test("each opener asks for its own form", () => {
  assert.equal(start({ kind: "log-in" }).form, "log-in");
  assert.equal(start({ kind: "sign-up" }).form, "sign-up");
  assert.equal(start(follow).form, "sign-up");
});

test("forgot and two-factor sit under the Log in tab", () => {
  assert.equal(tabOf("log-in"), "log-in");
  assert.equal(tabOf("forgot"), "log-in");
  assert.equal(tabOf("two-factor"), "log-in");
  assert.equal(tabOf("sign-up"), "sign-up");
});

test("switching tabs keeps the opener and drops a message or a challenge", () => {
  let dialog = start(follow);
  dialog = reduce(dialog, { type: "sent", notice: emailSent(follow) });
  dialog = reduce(dialog, { type: "switch", to: "log-in" });
  assert.deepEqual(dialog, { opener: follow, form: "log-in" });
  dialog = reduce(dialog, { type: "challenge", challenge: "c-1" });
  assert.deepEqual(dialog, { opener: follow, form: "two-factor", challenge: "c-1" });
  dialog = reduce(dialog, { type: "back" });
  assert.deepEqual(dialog, { opener: follow, form: "log-in" });
  dialog = reduce(dialog, { type: "forgot" });
  assert.equal(dialog.form, "forgot");
  dialog = reduce(dialog, { type: "switch", to: "sign-up" });
  assert.equal(dialog.form, "sign-up");
});

test("a sent message replaces the form and keeps the form it came from", () => {
  const dialog = reduce(start({ kind: "sign-up" }), { type: "sent", notice: resetSent });
  assert.equal(dialog.form, "sign-up");
  assert.equal(dialog.notice, resetSent);
});

test("the tabs go while a code is asked for", () => {
  assert.equal(showsTabs(start({ kind: "log-in" })), true);
  assert.equal(
    showsTabs(reduce(start({ kind: "log-in" }), { type: "challenge", challenge: "c" })),
    false,
  );
});

test("a follow says what following gives on Sign up and why on Log in", () => {
  const signUp = reasonLine(start(follow)) ?? "";
  assert.match(signUp, /Sign up to follow Alice/);
  assert.match(signUp, /sidebar/);
  assert.match(signUp, /bell/);
  assert.match(signUp, /notify/);
  assert.equal(
    reasonLine(reduce(start(follow), { type: "switch", to: "log-in" })),
    "Log in to follow Alice.",
  );
  assert.equal(reasonLine(reduce(start(follow), { type: "forgot" })), undefined);
  assert.equal(reasonLine(start({ kind: "log-in" })), undefined);
  assert.equal(reasonLine(start({ kind: "sign-up" })), undefined);
});

test("the sign-up message names the follow that waits for the emailed link", () => {
  assert.match(emailSent(follow).text, /follow Alice for you/);
  assert.doesNotMatch(emailSent({ kind: "sign-up" }).text, /follow/);
  assert.equal(emailSent(follow).kind, "email-sent");
});

test("closing forgets a follow unless the viewer signed in or is waiting for the email", () => {
  const dialog = start(follow);
  assert.equal(forgetsFollow(dialog, false), true);
  assert.equal(forgetsFollow(dialog, true), false);
  const waiting: Dialog = reduce(dialog, { type: "sent", notice: emailSent(follow) });
  assert.equal(forgetsFollow(waiting, false), false);
  // A reset link asked for does not carry the follow anywhere.
  assert.equal(forgetsFollow(reduce(dialog, { type: "sent", notice: resetSent }), false), true);
  // Nothing was pending for Log in or Sign up.
  assert.equal(forgetsFollow(start({ kind: "log-in" }), false), false);
});

test("a plain left click opens the dialog; the others follow the link", () => {
  assert.equal(opensDialog(plain, "/directory.html"), true);
  assert.equal(opensDialog({ ...plain, button: 1 }, "/directory.html"), false);
  assert.equal(opensDialog({ ...plain, button: 2 }, "/directory.html"), false);
  for (const key of ["ctrlKey", "metaKey", "shiftKey", "altKey"] as const) {
    assert.equal(opensDialog({ ...plain, [key]: true }, "/directory.html"), false, key);
  }
  assert.equal(opensDialog({ ...plain, defaultPrevented: true }, "/directory.html"), false);
});

test("the account page has the forms itself, so a click there follows the link", () => {
  assert.equal(opensDialog(plain, "/account.html"), false);
});

test("Tab wraps at the ends of the dialog", () => {
  assert.equal(tabTarget(2, 3, false), 0);
  assert.equal(tabTarget(0, 3, true), 2);
  assert.equal(tabTarget(1, 3, false), undefined);
  assert.equal(tabTarget(1, 3, true), undefined);
  // The dialog itself has the focus.
  assert.equal(tabTarget(-1, 3, false), 0);
  assert.equal(tabTarget(-1, 3, true), 2);
  assert.equal(tabTarget(0, 0, false), undefined);
});
