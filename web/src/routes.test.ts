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
  assert.equal(
    clean("/?broadcast=channel.hang&recording=1&t=45"),
    "/?broadcast=channel.hang&recording=1&t=45",
  );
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
