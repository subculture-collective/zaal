import assert from "node:assert/strict";
import test from "node:test";
import { appPath, canonicalPath, legacyPages } from "./routes.ts";

const clean = (link: string) => canonicalPath(new URL(link, "https://zaal.example"));

test("every legacy application entry maps to a route that can be opened directly", () => {
  for (const [old, route] of legacyPages) {
    assert.equal(clean(old), route);
    assert.ok(appPath(route), route);
  }
  assert.equal(
    clean("/channel.html?name=alice&tab=videos&sort=popular#latest"),
    "/@alice?tab=videos&sort=popular#latest",
  );
  assert.equal(clean("/clip.html?id=abc123&from=chat"), "/clips/abc123?from=chat");
  assert.equal(clean("/clip.html?favourites"), "/clips?favourites");
  assert.equal(
    clean("/directory.html?tab=live&tag=rock%20music"),
    "/browse?tab=live&tag=rock%20music",
  );
  assert.equal(clean("/account.html#verify=example"), "/account#verify=example");
  assert.equal(clean("/account.html?quick-add#example"), "/account?quick-add#example");
});

test("old watch links move to the channel's path and keep their playback parameters", () => {
  const id = "20261205T211135.123456Z";
  const address = `/watch/alice/recordings/${id}?t=45&end=60&utm_source=chat#at`;
  const query = `broadcast=alice.hang&recording=${id}&t=45&end=60&utm_source=chat`;
  for (const old of ["/", "/index.html"]) {
    assert.equal(clean(`${old}?${query}#at`), address, old);
  }
  assert.equal(clean(address), address);
  assert.equal(clean("/?broadcast=channel.hang"), "/watch/channel");
  // A broadcast with no path of its own stays exactly as it came.
  assert.equal(
    clean("/?broadcast=live.hang/transcode.hang"),
    "/?broadcast=live.hang/transcode.hang",
  );
  assert.equal(clean("/?broadcast=//outside.test"), "/?broadcast=//outside.test");
  for (const path of ["/watch/alice", `/watch/alice/recordings/${id}`])
    assert.equal(appPath(path), true, path);
  for (const path of ["/watch", "/watch/Alice", "/watch/alice/recordings/r1", "/watch/a/b/c"])
    assert.equal(appPath(path), false, path);
});

test("channels and clip IDs cannot turn old bookmarks into external links", () => {
  assert.equal(clean("/channel.html?name=//outside.test"), "/@%2F%2Foutside.test");
  assert.equal(clean("/clip.html?id=//outside.test"), "/clips/%2F%2Foutside.test");
  assert.equal(clean("/clip.html?id=.."), "/clips?id=..");
});

test("the router leaves documents, API endpoints and unknown locations alone", () => {
  for (const path of [
    "/about",
    "/docs/",
    "/api/me",
    "/hls/live",
    "/chat.html",
    "/stage.html",
    "/overlay.html",
    "/evidence.html",
    "/another-page",
    "/clips/one/two",
  ])
    assert.equal(appPath(path), false, path);
  for (const path of ["/@alice", "/clips/abcd", "/browse", "/account", "/desk", "/moderate"])
    assert.equal(appPath(path), true, path);
});
