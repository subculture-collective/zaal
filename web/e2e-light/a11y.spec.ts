// Automated WCAG 2.2 AA checks with axe, at a desktop and a phone width. Chromium only (see
// playwright.light.config.ts): axe reads the DOM and computed styles, which the engines share.
// The light theme runs every rule; dark and violet run the rules that depend on colour. Each
// state waits for its content first, so a page that never loads cannot pass empty.
import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./api.ts";

const widths = {
  desktop: { width: 1280, height: 720 },
  phone: { width: 390, height: 844 },
};
const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const colourRules = ["color-contrast", "link-in-text-block"];

const states: Record<string, (page: Page) => Promise<void>> = {
  Home: async (page) => {
    await page.goto("/");
    await expect(page.getByRole("main").getByText("First oscillator")).toBeVisible();
  },
  "Browse categories": async (page) => {
    await page.goto("/browse");
    await expect(page.getByRole("list", { name: "Categories" }).last()).toBeVisible();
  },
  "Browse live channels": async (page) => {
    await page.goto("/browse?tab=live");
    await expect(page.getByRole("list", { name: "Live channels", exact: true })).toBeVisible();
  },
  "channel home": async (page) => {
    await page.goto("/@alice");
    await expect(page.getByTestId("channel-followers")).toBeVisible();
    await expect(page.getByRole("main").getByText("Synth building, part one")).toBeVisible();
  },
  "channel about": async (page) => {
    await page.goto("/@alice?tab=about");
    await expect(page.getByText("alice is a made-up streamer.")).toBeVisible();
  },
  "channel schedule": async (page) => {
    await page.goto("/@alice?tab=schedule");
    await expect(page.getByRole("heading", { level: 1, name: "alice" })).toBeVisible();
    await expect(page.getByRole("main").getByText(/Loading/)).toHaveCount(0);
  },
  "channel videos": async (page) => {
    await page.goto("/@alice?tab=videos");
    await expect(page.getByRole("main").getByText("Synth building, part one")).toBeVisible();
  },
  "channel clips": async (page) => {
    await page.goto("/@alice?tab=clips");
    await expect(page.getByRole("main").getByText("First oscillator")).toBeVisible();
  },
  "recording on the watch page": async (page) => {
    await page.goto("/watch/alice/recordings/20260110T180000Z");
    await expect(page.getByText("hello from the replay")).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "Player controls" })).toBeVisible();
  },
  "mature warning": async (page) => {
    await mature(page);
    await page.goto("/watch/alice");
    await expect(page.getByRole("button", { name: "Start watching" })).toBeVisible();
  },
  "search results": async (page) => {
    await page.goto("/search?q=a");
    await expect(page.getByRole("main").getByRole("link", { name: /alice/ }).first()).toBeVisible();
  },
  "signed-out account": async (page) => {
    await page.goto("/account");
    await expect(page.getByRole("main").getByLabel("Email").first()).toBeVisible();
  },
  "search suggestions": async (page) => {
    await page.goto("/");
    await page.getByRole("combobox", { name: "Search Zaal" }).fill("al");
    const list = page.getByRole("listbox", { name: "Suggestions" });
    await expect(list.getByRole("option").first()).toBeVisible();
  },
  "More menu": async (page) => {
    await page.goto("/");
    // Phones have a theme select in the bar instead.
    const more = page.getByRole("button", { name: "More" });
    if (await more.isVisible()) {
      await more.click();
      await expect(page.getByRole("menu", { name: "More" })).toBeVisible();
    }
  },
  "sign-in dialog": async (page) => {
    await page.goto("/");
    await page.getByRole("banner").getByRole("link", { name: "Log in" }).click();
    await expect(page.getByRole("dialog", { name: "Log in or sign up" })).toBeVisible();
  },
  "player settings": async (page) => {
    await page.goto("/watch/alice/recordings/20260110T180000Z");
    // The clip link arrives with the session and moves the buttons after it; a click aimed at
    // Settings before then can land on the next button.
    await expect(page.getByRole("link", { name: "Sign in to clip" })).toBeVisible();
    const speed = page.getByRole("radio", { name: "1.5x" });
    await expect(async () => {
      if (!(await speed.isVisible())) {
        await page.getByRole("button", { name: "Settings", exact: true }).click();
      }
      await expect(speed).toBeVisible({ timeout: 1000 });
    }).toPass();
  },
  "keyboard shortcuts dialog": async (page) => {
    await page.goto("/watch/alice/recordings/20260110T180000Z");
    await expect(page.getByText("hello from the replay")).toBeVisible();
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  },
  "theater mode": async (page) => {
    await page.goto("/watch/alice/recordings/20260110T180000Z");
    await expect(page.getByText("hello from the replay")).toBeVisible();
    await page.keyboard.press("t");
    await expect(page.locator(".watch[data-theater]")).toBeVisible();
  },
};

/** Says alice's stream is for adults, which puts the warning in the player's place. */
async function mature(page: Page) {
  await page.route("**/api/channels/alice/info", (route) =>
    route.fulfill({
      json: {
        followers: 3,
        title: "Building a synth",
        category: "Music",
        tags: [],
        language: "en",
        mature: true,
        avatar_url: "",
        about: "",
        rules: "",
        rules_version: 0,
        accent: "",
        banner_url: "",
        links: [],
        panels: [],
      },
    }),
  );
}

// The only findings set aside: one rule on one element each, with the reason.
const exceptions = [
  {
    // axe counts the channel badge's initial as part of the option's visible label. It is a
    // picture of the channel, hidden from assistive technology; the name starts with the label.
    rule: "label-content-name-mismatch",
    element: /^#\S+-opt-\d+$/,
  },
];

/** The violations, short enough to read in a failure. */
async function violations(page: Page, rules?: string[]) {
  const axe = new AxeBuilder({ page });
  const results = await (rules ? axe.withRules(rules) : axe.withTags(wcag)).analyze();
  // axe files text in the very colour of its background (1:1) as "incomplete", not as a
  // violation, which would let invisible text pass.
  const invisible = results.incomplete.flatMap((result) => {
    const nodes = result.nodes.filter((node) =>
      node.any.some((check) => check.data?.messageKey === "equalRatio"),
    );
    return result.id === "color-contrast" && nodes.length ? [{ ...result, nodes }] : [];
  });
  return [...results.violations, ...invisible].flatMap(({ id, help, nodes }) => {
    const found = nodes
      .filter(
        (node) => !exceptions.some((e) => e.rule === id && e.element.test(node.target.join(" "))),
      )
      .map((node) => `${node.target.join(" ")}: ${node.failureSummary}`);
    return found.length ? [{ id, help, nodes: found }] : [];
  });
}

for (const [width, viewport] of Object.entries(widths)) {
  test.describe(width, () => {
    test.use({ viewport });
    for (const [name, open] of Object.entries(states)) {
      test(`${name} has no WCAG 2.2 AA violations`, async ({ page }) => {
        await open(page);
        // A colour part way through a transition is not the one a viewer reads.
        await page.addStyleTag({
          content: "*, *::before, *::after { transition: none !important }",
        });
        expect.soft(await violations(page), "light").toEqual([]);
        for (const theme of ["dark", "violet"]) {
          await page.evaluate((name) => {
            document.documentElement.dataset.theme = name;
          }, theme);
          expect.soft(await violations(page, colourRules), theme).toEqual([]);
        }
      });
    }
  });
}
