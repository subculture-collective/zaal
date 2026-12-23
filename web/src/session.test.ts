import assert from "node:assert/strict";
import { test } from "node:test";
import { grantFrom } from "./session.ts";

test("puts the token on the relay URL and keeps its lifetime", () => {
  const grant = grantFrom({
    broadcast: "a.hang",
    relay_url: "https://relay.example",
    token: "x.y.z",
    expires_at: "2026-12-05T00:05:00Z",
    expires_in: 300,
  });
  assert.deepEqual(grant, { url: "https://relay.example/?jwt=x.y.z", ttlMs: 300_000 });
});

test("leaves the address of another vendor's relay as it is", () => {
  const grant = grantFrom({
    broadcast: "a.hang",
    relay_url: "https://vendor.example/viewer-token",
    token: "",
    expires_at: "2026-12-05T00:05:00Z",
    expires_in: 300,
  });
  assert.equal(grant.url, "https://vendor.example/viewer-token");
});

test("passes on the LL-HLS playlist", () => {
  const grant = grantFrom({
    broadcast: "a.hang",
    relay_url: "https://relay.example",
    token: "x.y.z",
    expires_at: "2026-12-05T00:05:00Z",
    expires_in: 300,
    hls_url: "https://hls.example/a.hang/index.m3u8",
  });
  assert.equal(grant.hlsUrl, "https://hls.example/a.hang/index.m3u8");
  assert.equal("hlsTtlMs" in grant, false);
});

test("passes on how long the LL-HLS playlist's URL works", () => {
  const grant = grantFrom({
    broadcast: "a.hang",
    relay_url: "https://relay.example",
    token: "x.y.z",
    expires_at: "2026-12-05T00:05:00Z",
    expires_in: 300,
    hls_url: "https://edge.example/1800000000.sig/a.hang/index.m3u8",
    hls_expires_in: 3_580,
  });
  assert.equal(grant.hlsTtlMs, 3_580_000);
});
