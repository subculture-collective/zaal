// What each main page looks like, at both widths in the light theme, and on a desktop in dark
// and violet where the page has surfaces of its own. The data is synthetic (e2e-light/data.ts),
// the clock is fixed and nothing moves, so a difference is a change in the app.
import type { Page } from "@playwright/test";
import { expect, test } from "../e2e-light/api.ts";
import { signInAsStreamer } from "./streamer.ts";

type Theme = "light" | "dark" | "violet";

interface Surface {
  name: string;
  path: string;
  themes?: Theme[];
  signedIn?: boolean;
  /** Waits for what the page loads after it first draws, and holds still anything that moves. */
  ready: (page: Page) => Promise<void>;
}

const all: Theme[] = ["light", "dark", "violet"];

const shows = async (page: Page, ...texts: (string | RegExp)[]) => {
  for (const text of texts) await expect(page.getByText(text).first()).toBeVisible();
};

const surfaces: Surface[] = [
  {
    name: "home",
    path: "/",
    themes: all,
    ready: (page) =>
      shows(page, "Building a synth", "Synth building, part one", "First oscillator"),
  },
  {
    name: "browse",
    path: "/browse?tab=live",
    ready: (page) => shows(page, "Building a synth", "Speedrun practice"),
  },
  {
    name: "channel",
    path: "/@alice",
    ready: (page) => shows(page, "3 followers", "Watch live"),
  },
  {
    name: "recording",
    path: "/watch/alice/recordings/20260110T180000Z",
    themes: all,
    ready: async (page) => {
      await shows(page, "hello from the replay");
      // Stopped at one time, with the whole recording buffered, so the controls read the same.
      const video = page.locator("#player video");
      await expect
        .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
        .toBeGreaterThan(0);
      await video.evaluate(async (v: HTMLVideoElement) => {
        v.pause();
        const seeked = new Promise((done) => v.addEventListener("seeked", done, { once: true }));
        v.currentTime = 4;
        await seeked;
      });
      await expect
        .poll(() => video.evaluate((v: HTMLVideoElement) => v.buffered.end(v.buffered.length - 1)))
        .toBeGreaterThan(11.9);
      const controls = page.getByRole("toolbar", { name: "Player controls" });
      await expect(controls.locator(".player-time")).toHaveText("0:04 / 0:12");
    },
  },
  {
    name: "search",
    path: "/search?q=a",
    ready: (page) => shows(page, "Live now", "alice"),
  },
  {
    name: "account-signed-out",
    path: "/account",
    ready: (page) => shows(page, "signed out"),
  },
  {
    name: "desk-channel",
    path: "/desk#channel",
    themes: all,
    signedIn: true,
    ready: (page) => shows(page, "alice · On air", "Replace the stream key", "Stream and channel"),
  },
  {
    name: "desk",
    path: "/desk",
    themes: all,
    signedIn: true,
    ready: (page) => shows(page, "alice · On air", "Connected", "Raid mode off."),
  },
];

for (const { name, path, themes = ["light"], signedIn, ready } of surfaces) {
  for (const theme of themes) {
    const tag = theme === "light" ? [] : ["@desktop"];
    test(`${name} in ${theme}`, { tag }, async ({ page }) => {
      // Every "3 days ago" and date reads the same on any day. Timers keep running.
      await page.clock.setFixedTime("2026-01-15T20:00:00Z");
      // The app's <head> reads this before first paint.
      await page.addInitScript((value) => localStorage.setItem("zaal-theme", value), theme);
      if (signedIn) await signInAsStreamer(page);
      await page.goto(path);
      await ready(page);
      await page.waitForLoadState("networkidle");
      await page.evaluate(async () => {
        await document.fonts.ready;
        const broken = [...document.fonts].filter((face) => face.status === "error");
        if (broken.length) throw new Error(`fonts did not load: ${broken.map((f) => f.family)}`);
        await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
      });
      await expect(page).toHaveScreenshot(`${name}-${theme}.png`, {
        fullPage: true,
        stylePath: `${import.meta.dirname}/screenshot.css`,
      });
    });
  }
}
