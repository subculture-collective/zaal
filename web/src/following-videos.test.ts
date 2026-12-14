import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { followingVideos, videoDate, videoTitle } from "./following-videos.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const answer = (response: Response) => {
  globalThis.fetch = (async () => response) as typeof fetch;
};

test("a video is called by its title, or by what it is", () => {
  const at = "2026-12-05T21:00:00Z";
  assert.equal(videoTitle({ kind: "recording", title: "Rook endgames", at }), "Rook endgames");
  assert.equal(videoTitle({ kind: "clip", title: "A fork", by: "Bob", at }), "A fork");
  assert.equal(videoTitle({ kind: "clip", title: "", by: "Bob", at }), "Clip by Bob");
  assert.equal(videoTitle({ kind: "clip", title: "", at }), "Clip by a viewer");
  assert.equal(videoTitle({ kind: "recording", title: "", at }), `Broadcast of ${videoDate(at)}`);
});

test("a date is written for the viewer, and a bad one is left out", () => {
  assert.match(videoDate("2026-12-05T21:00:00Z", "en-US"), /Dec 5, 2026/);
  assert.equal(videoDate("not a time"), "");
});

test("the list is what the server sends, in the server's order", async () => {
  const videos = [
    { kind: "clip", id: "b", at: "2026-12-06T00:00:00Z" },
    { kind: "recording", id: "a", at: "2026-12-05T00:00:00Z" },
  ];
  answer(Response.json({ videos }));
  assert.deepEqual(await followingVideos(), videos);
});

test("a server with no recordings lists none, and any other failure throws", async () => {
  answer(new Response("{}", { status: 503 }));
  assert.deepEqual(await followingVideos(), []);
  answer(new Response("{}", { status: 401 }));
  await assert.rejects(followingVideos(), /401/);
  answer(new Response("{}", { status: 500 }));
  await assert.rejects(followingVideos(), /500/);
});
