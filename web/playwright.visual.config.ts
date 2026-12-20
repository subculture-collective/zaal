// Screenshots of the main pages, compared with the reviewed ones in e2e-visual/baselines/.
// Fonts and antialiasing differ from one machine to the next, so it only runs in the container
// that scripts/visual.sh starts, here and in CI. See e2e-visual/README.md.
import { defineConfig, devices } from "@playwright/test";
import light from "./playwright.light.config.ts";

if (!process.env.ZAAL_VISUAL_CONTAINER) {
  throw new Error("Run `make e2e-visual` from the repository root: see web/e2e-visual/README.md.");
}

export default defineConfig({
  // The same built app and preview server as the light suite.
  ...light,
  testDir: "e2e-visual",
  outputDir: "test-results-visual/run",
  snapshotPathTemplate: "{testDir}/baselines/{arg}-{projectName}{ext}",
  // A run must not make its own baselines: a missing one fails.
  updateSnapshots: "none",
  expect: {
    toHaveScreenshot: {
      // How far one pixel's colour may move (0 to 1) and how many pixels may move farther.
      // Runs in the same container differ by nothing, so this is only room for another CPU
      // drawing an antialiased edge or a gradient a shade off. The default, 0.2, would pass a
      // grey or a border that changed; a layout shift moves thousands of pixels.
      threshold: 0.1,
      maxDiffPixels: 40,
    },
  },
  use: { ...light.use, contextOptions: { reducedMotion: "reduce" }, colorScheme: "light" },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    {
      // A phone at one pixel per point, so its images stay small.
      name: "phone",
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 },
      // The other themes are token swaps, which the desktop images already show.
      grepInvert: /@desktop/,
    },
  ],
});
