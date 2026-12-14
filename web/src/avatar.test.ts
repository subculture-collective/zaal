import assert from "node:assert/strict";
import { test } from "node:test";
import { AVATAR_MAX_BYTES, avatarFileProblem, avatarPath } from "./avatar.ts";

test("avatarPath names a channel's avatar", () => {
  assert.equal(avatarPath("alice_1"), "/api/channels/alice_1/avatar");
});

test("avatarFileProblem refuses an empty file and one over 2 MB, with the server's words", () => {
  assert.equal(avatarFileProblem({ size: 0 }), "image: choose an image file");
  assert.equal(avatarFileProblem({ size: AVATAR_MAX_BYTES + 1 }), "image: at most 2 MB");
  assert.equal(avatarFileProblem({ size: AVATAR_MAX_BYTES }), undefined);
  assert.equal(avatarFileProblem({ size: 1 }), undefined);
});
