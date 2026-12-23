import assert from "node:assert/strict";
import { test } from "node:test";
import { grantFrom, relaySession } from "./session.ts";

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

test("passes on that every relay is full, and when to ask again", () => {
  const reply = {
    broadcast: "a.hang",
    relay_url: "https://relay.example",
    token: "x.y.z",
    expires_at: "2026-12-05T00:05:00Z",
    expires_in: 300,
    hls_url: "https://hls.example/a.hang/index.m3u8",
  };
  assert.equal(grantFrom({ ...reply, moq_retry_in: 150 }).moqRetryMs, 150_000);
  assert.equal("moqRetryMs" in grantFrom(reply), false);
});

test("names the relay to keep and those that failed, and passes on the one it is given", async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    return Response.json({
      broadcast: "a.hang",
      relay_url: "https://eu.example",
      token: "x",
      expires_at: "2026-12-05T00:05:00Z",
      expires_in: 300,
      relay: "eu-1",
      hls_url: "https://hls.example/a.hang/index.m3u8",
      cdn: "one",
    });
  });
  const session = relaySession("/api/session", "a b.hang");
  const grant = await session();
  assert.deepEqual([grant.relay, grant.cdn], ["eu-1", "one"]);
  await session({ relay: "eu-1", failed: ["us-1", "us-2"] });
  await session({ cdn: "one", failedCdns: ["two", "three"], hlsOnly: true });
  assert.deepEqual(urls, [
    "/api/session?broadcast=a+b.hang",
    "/api/session?broadcast=a+b.hang&relay=eu-1&failed=us-1&failed=us-2",
    "/api/session?broadcast=a+b.hang&cdn=one&failed_cdn=two&failed_cdn=three&hls_only=1",
  ]);
});
