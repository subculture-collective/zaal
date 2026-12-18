import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTrack, skip } from "./watch-queue.ts";

test("skipping consecutive missing entries respects direction and stops at the ends", () => {
  const queue = { ids: ["a", "b", "c", "d"], index: 1, autoplay: true };
  const forward = skip(skip(queue, false), false);
  assert.deepEqual(forward.ids, ["a", "d"]);
  assert.equal(forward.ids[forward.index], "d");
  const end = skip(forward, false);
  assert.equal(end.index, end.ids.length);
  const back = skip(skip({ ...queue, index: 2 }, true), true);
  assert.equal(back.ids[back.index], "a");
  assert.equal(skip(back, true).index, 0);
});

test("an inaccessible list never falls back to resolving a stored ID as a clip", async (t) => {
  const source = "/api/playlists/private";
  const signal = new AbortController().signal;
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return new Response(null, { status: 404 });
  });
  await assert.rejects(resolveTrack(source, "42", signal), /Playlist unavailable/);
  assert.deepEqual(requests, [source]);
});

test("a removed moment or missing recording cannot supply a media URL", async (t) => {
  const source = "/api/playlists/weekend";
  const signal = new AbortController().signal;
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return Response.json(
      url === source
        ? { items: [{ id: 2, broadcast: "a.hang", recording: "old", start_ms: 0, end_ms: 5000 }] }
        : { recordings: [{ id: "other", duration_ms: 8000, playlist: "other.m3u8" }] },
    );
  });
  assert.equal(await resolveTrack(source, "1", signal), undefined);
  assert.equal(await resolveTrack(source, "2", signal), undefined);
  assert.deepEqual(requests, [source, source, "/api/vods?broadcast=a.hang"]);
});
