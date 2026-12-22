// A streamer's accent colour on their channel page (#789). Any colour may be chosen. Each theme
// then draws the closest shade of it that reads there: the colour is mixed toward black (light) or
// white (dark, violet) until its contrast is at least 4.5:1 (WCAG 2 AA for text) against both
// surfaces it sits on, --felt and --board. The same ratio covers text on a button filled with the
// shade and drawn in --felt, and is well over the 3:1 that borders and underlines need.
import type { CSSProperties } from "react";

/** --felt and --board of each theme, from styles/zaal.css; accent.test.ts checks they match. */
export const themeSurfaces = {
  light: ["#f4f2f8", "#eae6f1"],
  dark: ["#17151f", "#211e2b"],
  violet: ["#3b2f63", "#322856"],
} as const;

export type Theme = keyof typeof themeSurfaces;

const channels = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** `accent` itself if it reads in the theme, else the first mix toward black or white that does. */
export function readable(accent: string, theme: Theme): string {
  const toward = theme === "light" ? 0 : 255;
  const from = channels(accent);
  for (let step = 0; ; step++) {
    const mixed = from.map((value) => Math.round(value + ((toward - value) * step) / 100));
    const shade = `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
    if (step >= 100 || themeSurfaces[theme].every((surface) => contrast(shade, surface) >= 4.5)) {
      return shade;
    }
  }
}

/**
 * The custom properties styles/channel.css reads, or undefined for no accent: then the page keeps
 * Zaal's own colours. A value that is not #rrggbb is treated as none.
 */
export function accentStyle(accent: string | undefined): CSSProperties | undefined {
  if (!accent || !/^#[0-9a-f]{6}$/.test(accent)) return undefined;
  return {
    "--accent-light": readable(accent, "light"),
    "--accent-dark": readable(accent, "dark"),
    "--accent-violet": readable(accent, "violet"),
  } as CSSProperties;
}
