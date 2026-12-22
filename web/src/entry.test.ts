import assert from "node:assert/strict";
import { test } from "node:test";
import { entryTo, markEntry, noteLocation, sourceOfPath, sourceOfReferrer } from "./entry.ts";

const origin = "https://zaal.example";

test("names the page of Zaal a viewer came from", () => {
  const paths = ["/", "/browse", "/category", "/tag", "/search", "/following", "/@alice"];
  assert.deepEqual(paths.map(sourceOfPath), [
    "home",
    "browse",
    "browse",
    "browse",
    "browse",
    "following",
    "zaal",
  ]);
});

test("reads a page load's referrer, keeping an outside site's host name only", () => {
  assert.deepEqual(sourceOfReferrer("", origin), { source: "link" });
  assert.deepEqual(sourceOfReferrer(`${origin}/following?x=1`, origin), { source: "following" });
  assert.deepEqual(sourceOfReferrer("https://forum.example.org/thread/7?user=bo", origin), {
    source: "outside",
    referrer: "forum.example.org",
  });
  assert.deepEqual(sourceOfReferrer("android-app://com.example.mail", origin), { source: "link" });
});

test("the page before the stream is the source, unless a raid or reminder led there", (t) => {
  const store = new Map<string, string>();
  const real = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
  t.after(() => {
    if (real) Object.defineProperty(globalThis, "sessionStorage", real);
  });
  noteLocation("/browse");
  noteLocation("/watch/alice");
  noteLocation("/watch/alice");
  assert.deepEqual(entryTo("alice.hang"), { source: "browse" });
  markEntry("raid", "alice.hang");
  assert.deepEqual(entryTo("alice.hang"), { source: "raid" });
  assert.deepEqual(entryTo("bob.hang"), { source: "browse" });
});
