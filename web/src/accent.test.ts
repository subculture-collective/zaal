import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { accentStyle, contrast, readable, type Theme, themeSurfaces } from "./accent.ts";

const themes = Object.keys(themeSurfaces) as Theme[];

test("every accent reads at 4.5:1 on each theme's surfaces", () => {
  const steps = [0, 51, 102, 153, 204, 255].map((v) => v.toString(16).padStart(2, "0"));
  for (const r of steps)
    for (const g of steps)
      for (const b of steps)
        for (const theme of themes) {
          const shade = readable(`#${r}${g}${b}`, theme);
          for (const surface of themeSurfaces[theme])
            assert.ok(contrast(shade, surface) >= 4.5, `#${r}${g}${b} in ${theme}: ${shade}`);
        }
});

test("a colour that already reads is kept", () => {
  assert.equal(readable("#0b7558", "light"), "#0b7558");
  assert.equal(readable("#6adbb8", "dark"), "#6adbb8");
});

test("no accent, or a malformed one, leaves the page's colours", () => {
  assert.equal(accentStyle(""), undefined);
  assert.equal(accentStyle(undefined), undefined);
  assert.equal(accentStyle("red"), undefined);
});

test("the surfaces match the theme tokens", () => {
  const css = readFileSync(new URL("./styles/zaal.css", import.meta.url), "utf8");
  const block = (selector: string) => css.slice(css.indexOf(selector)).split("}")[0];
  const selectors: Record<Theme, string> = {
    light: ":root {",
    dark: ':root[data-theme="dark"] {',
    violet: ':root[data-theme="violet"] {',
  };
  for (const theme of themes) {
    const [felt, board] = themeSurfaces[theme];
    assert.match(block(selectors[theme]), new RegExp(`--felt: ${felt};\\s+--board: ${board};`));
  }
});
