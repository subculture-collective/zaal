import assert from "node:assert/strict";
import { test } from "node:test";
import { admit, forOrigin, importKeys } from "./token.mjs";

// The token TestHLSTokenFormat in control/session signs, and its public key.
const TOKEN =
  "1800000000.yOcMCszb7cME-eq9IiLGjpyIq_EEuCmifTfPVarM99p84ojJS_38HcCLa2CIeP7UHA6ca0CQF0i07ErIgKPNAA";
const KEY = "vPtisxnP_6GN-LsMoAaRfwlD7-66RAyGlebu6pXeXp0";
const BEFORE = 1_799_990_000_000;
const ask = async (path, now = BEFORE, keys = KEY) =>
  admit(new Request(`https://cdn.example${path}`), await importKeys(keys), now);

test("takes a token of controld's out of the cache's URL and gives it back to the origin", async () => {
  const query = "_HLS_msn=4&_HLS_part=1";
  const request = await ask(`/${TOKEN}/alice.hang/source/v_stream.m3u8?${query}`);
  assert.equal(request.url, `https://cdn.example/alice.hang/source/v_stream.m3u8?${query}`);
  const origin = forOrigin(request, "/hls");
  assert.equal(
    origin.url,
    `https://cdn.example/hls/${TOKEN}/alice.hang/source/v_stream.m3u8?${query}`,
  );
  assert.equal(origin.headers.has("x-hls-token"), false);
});

test("accepts either of two keys", async () => {
  const other = "A6EHv_POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg";
  assert.ok((await ask(`/${TOKEN}/alice.hang/index.m3u8`, BEFORE, `${other} ${KEY}`)).url);
});

test("refuses a missing, expired, changed or borrowed token", async () => {
  // Known by now, so this also shows that memory is no way around the checks.
  await ask(`/${TOKEN}/alice.hang/index.m3u8`);
  const tampered = TOKEN.replace(".y", ".z");
  for (const [name, path, now] of [
    ["missing", "/alice.hang/index.m3u8"],
    ["expired", `/${TOKEN}/alice.hang/index.m3u8`, 1_800_000_000_000],
    ["about to expire", `/${TOKEN}/alice.hang/index.m3u8`, 1_799_999_975_000],
    ["another broadcast", `/${TOKEN}/bob.hang/index.m3u8`],
    ["tampered", `/${tampered}/alice.hang/index.m3u8`],
    ["a later expiry", `/${TOKEN.replace("1800", "1900")}/alice.hang/index.m3u8`],
    ["only a token", `/${TOKEN}`],
  ]) {
    const response = await ask(path, now);
    assert.equal(response.status, 403, name);
    assert.equal(response.headers.get("cache-control"), "no-store", name);
  }
});
