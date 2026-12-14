import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { ApiError, api, emailLink, groupSecret, needsSecondFactor, upload } from "./account-api.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("api sends JSON and returns the reply", async () => {
  let sent: RequestInit | undefined;
  globalThis.fetch = async (_url, init) => {
    sent = init;
    return Response.json({ name: "ada", role: "viewer" });
  };
  assert.deepEqual(await api("POST", "/api/auth/sign-in", { email: "a@b.c" }), {
    name: "ada",
    role: "viewer",
  });
  assert.equal(sent?.method, "POST");
  assert.equal(sent?.body, '{"email":"a@b.c"}');
});

test("upload sends the file as the body, with its own type, and throws the server's message", async () => {
  let sent: RequestInit | undefined;
  globalThis.fetch = async (_url, init) => {
    sent = init;
    return Response.json({ avatar_url: "/api/avatars/a/b.jpg" });
  };
  const file = new Blob(["x"], { type: "image/png" });
  assert.deepEqual(await upload("/api/channels/a/avatar", file), {
    avatar_url: "/api/avatars/a/b.jpg",
  });
  assert.equal(sent?.method, "PUT");
  assert.equal(sent?.body, file);
  assert.deepEqual(sent?.headers, { "Content-Type": "image/png" });
  globalThis.fetch = async () => Response.json({ error: "image: at most 2 MB" }, { status: 413 });
  await assert.rejects(upload("/x", file), new ApiError("image: at most 2 MB", 413));
});

test("api throws the server's message, or the status line", async () => {
  globalThis.fetch = async () => Response.json({ error: "wrong password" }, { status: 401 });
  await assert.rejects(api("POST", "/api/auth/sign-in", {}), new ApiError("wrong password", 401));
  globalThis.fetch = async () => new Response("", { status: 502, statusText: "Bad Gateway" });
  await assert.rejects(api("GET", "/api/me"), new ApiError("502 Bad Gateway", 502));
});

test("api accepts an empty 204 reply", async () => {
  globalThis.fetch = async () => new Response(null, { status: 204 });
  assert.deepEqual(await api("POST", "/api/auth/sign-out"), {});
});

test("emailLink reads the token from the fragment", () => {
  assert.deepEqual(emailLink("#verify=abc-123"), { kind: "verify", token: "abc-123" });
  assert.deepEqual(emailLink("#reset=abc"), { kind: "reset" });
  assert.deepEqual(emailLink("#email=xyz_9"), { kind: "email", token: "xyz_9" });
  assert.deepEqual(emailLink(""), { kind: "none" });
  assert.deepEqual(emailLink("#other=1"), { kind: "none" });
});

test("needsSecondFactor tells a challenge from a user", () => {
  assert.equal(needsSecondFactor({ two_factor_required: true, challenge: "abc" }), true);
  assert.equal(needsSecondFactor({ email: "a@b.c", name: "ada", role: "viewer" }), false);
});

test("groupSecret splits a secret into groups of four", () => {
  assert.equal(groupSecret("ABCDEFGHIJ"), "ABCD EFGH IJ");
  assert.equal(groupSecret(""), "");
});
