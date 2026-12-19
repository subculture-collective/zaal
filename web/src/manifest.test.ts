// The install manifest lives with the other static files in site/, outside Vite's build, so
// nothing else notices a renamed icon or a brand colour that moved on without it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const site = new URL("../../site/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const manifest = JSON.parse(read("../../site/manifest.webmanifest"));
const page = read("../index.html");
const styles = read("./styles/zaal.css");

test("each icon is a PNG of the size the manifest names", () => {
  for (const { src, sizes } of manifest.icons) {
    const png = readFileSync(new URL(`.${src}`, site));
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes, src);
  }
});

test("the app page links the manifest, and its colours are the brand's", () => {
  assert.match(page, /rel="manifest" href="\/manifest\.webmanifest"/);
  const [light, dark] = [...styles.matchAll(/--felt: (#[0-9a-f]{6});/g)].map((m) => m[1]);
  assert.equal(manifest.theme_color, light);
  assert.equal(manifest.background_color, light);
  for (const color of [light, dark]) {
    assert.ok(page.toLowerCase().includes(`name="theme-color" content="${color}"`), color);
  }
});
