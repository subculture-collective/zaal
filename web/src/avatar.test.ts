import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AVATAR_MAX_BYTES,
  avatarFileProblem,
  avatarPath,
  avatarSource,
  avatarView,
  initialOf,
} from "./avatar.ts";

test("avatarPath names a channel's avatar", () => {
  assert.equal(avatarPath("alice_1"), "/api/channels/alice_1/avatar");
});

test("avatarFileProblem refuses an empty file and one over 2 MB, with the server's words", () => {
  assert.equal(avatarFileProblem({ size: 0 }), "image: choose an image file");
  assert.equal(avatarFileProblem({ size: AVATAR_MAX_BYTES + 1 }), "image: at most 2 MB");
  assert.equal(avatarFileProblem({ size: AVATAR_MAX_BYTES }), undefined);
  assert.equal(avatarFileProblem({ size: 1 }), undefined);
});

test("initialOf is the first letter or digit in upper case", () => {
  assert.equal(initialOf("alice"), "A");
  assert.equal(initialOf("_ zed"), "Z");
  assert.equal(initialOf("9lives"), "9");
  assert.equal(initialOf("élan"), "É");
  assert.equal(initialOf(""), "?");
  assert.equal(initialOf("___"), "?");
});

test("avatarSource takes a path on this site or a web URL and nothing else", () => {
  assert.equal(
    avatarSource("/api/avatars/alice/0123456789abcdef.jpg"),
    "/api/avatars/alice/0123456789abcdef.jpg",
  );
  assert.equal(avatarSource(" https://images.example/me.png "), "https://images.example/me.png");
  assert.equal(avatarSource("http://images.example/me.png"), "http://images.example/me.png");
  for (const bad of [
    "",
    "   ",
    undefined,
    null,
    "//evil.example/x.png",
    "javascript:alert(1)",
    "data:image/png;base64,AA",
    "me.png",
  ]) {
    assert.equal(avatarSource(bad), undefined, String(bad));
  }
});

test("avatarView shows the image, or the initial when there is none or it failed", () => {
  const url = "/api/avatars/alice/0123456789abcdef.jpg";
  assert.deepEqual(avatarView("alice", url), { kind: "image", src: url });
  assert.deepEqual(avatarView("alice", ""), { kind: "initial", letter: "A" });
  assert.deepEqual(avatarView("alice", undefined), { kind: "initial", letter: "A" });
  assert.deepEqual(avatarView("alice", url, url), { kind: "initial", letter: "A" });
  // A new avatar after a failed one is tried.
  assert.deepEqual(avatarView("alice", "https://images.example/new.png", url), {
    kind: "image",
    src: "https://images.example/new.png",
  });
});
