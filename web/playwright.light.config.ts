// The core viewer flows in Chromium, Firefox and WebKit, with no media stack: the built app is
// served by `vite preview`, and each test answers the API from synthetic data (e2e-light/api.ts).
// playwright.config.ts has the tests that need the real stack. See e2e-light/README.md.
import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_LIGHT_PORT ?? 5290);
const url = `http://127.0.0.1:${port}`;
const build = "node_modules/.cache/e2e-light";
// Nothing listens on port 1, so a request the routes miss cannot reach a local dev service. WebKit
// can let one by from a page it is leaving; the server logs a proxy error for it, harmlessly.
const nowhere = "http://127.0.0.1:1";

export default defineConfig({
  testDir: "e2e-light",
  // Its own folder: each run empties it, and `make e2e` keeps its results in test-results/.
  outputDir: "test-results-light",
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: url,
    // A service worker would answer requests before the fixtures see them.
    serviceWorkers: "block",
    // Dates and language names read the same on every machine.
    locale: "en-US",
    timezoneId: "UTC",
    // What a failure leaves behind holds only synthetic data.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: devices["Desktop Chrome"] },
    // axe reads the DOM and computed styles, which the engines share, so it runs once.
    { name: "firefox", use: devices["Desktop Firefox"], testIgnore: "a11y.spec.ts" },
    { name: "webkit", use: devices["Desktop Safari"], testIgnore: "a11y.spec.ts" },
  ],
  webServer: {
    command: `npx --no-install vite build --outDir ${build} --emptyOutDir && npx --no-install vite preview --outDir ${build} --port ${port} --strictPort`,
    env: {
      CONTROL_URL: nowhere,
      VITE_RELAY_URL: nowhere,
      VITE_CHAT_URL: `ws://127.0.0.1:${port}/connection/websocket`,
    },
    url,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    stdout: "pipe",
  },
});
