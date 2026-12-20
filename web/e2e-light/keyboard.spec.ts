// The covered pages driven by keyboard: the skip link, a focus ring that can be seen, and menus,
// dialogs, the search box and the player's popovers, which open, keep or return the focus and
// close with Escape. These are what axe cannot tell from the DOM at rest (a11y.spec.ts).
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./api.ts";

const recording = "/watch/alice/recordings/20260110T180000Z";
const phone = { width: 390, height: 844 };

/**
 * What is wrong with the focused element as a keyboard user sees it: wholly behind something else,
 * or with no focus ring of at least 3:1 against what is around it (WCAG 2.4.11 and 1.4.11).
 */
function focusProblem(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return "nothing has the focus";
    const named = `${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 40)}"`;
    const box = element.getClientRects()[0];
    if (!box) return `${named} is not shown`;
    // Hidden altogether, which is what 2.4.11 forbids: none of nine points across it is its own.
    const seen = [0.05, 0.5, 0.95].some((x) =>
      [0.05, 0.5, 0.95].some((y) => {
        const at = document.elementFromPoint(box.left + box.width * x, box.top + box.height * y);
        return !!at && (element.contains(at) || !!at.closest("label")?.contains(element));
      }),
    );
    if (!seen) return `${named} is hidden or off screen`;

    const style = getComputedStyle(element);
    if (style.outlineStyle === "none" || Number.parseFloat(style.outlineWidth) < 2)
      return `${named} has no focus ring`;
    const luminance = (color: string) => {
      const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map((part) => {
        const c = Number(part) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    // The ring is drawn outside the element, so it is read against the nearest painted ancestor.
    let around = element.parentElement;
    while (around && /, 0\)$|transparent/.test(getComputedStyle(around).backgroundColor))
      around = around.parentElement;
    const behind = luminance(getComputedStyle(around ?? document.body).backgroundColor);
    const ring = luminance(style.outlineColor);
    const ratio = (Math.max(ring, behind) + 0.05) / (Math.min(ring, behind) + 0.05);
    return ratio >= 3 ? null : `${named} has a focus ring of ${ratio.toFixed(2)}:1`;
  });
}

/** {@link focusProblem}, once the page has scrolled: WebKit does so a moment after the key. */
async function settledProblem(page: Page) {
  const deadline = Date.now() + 1_000;
  for (;;) {
    const problem = await focusProblem(page);
    if (!problem || problem === "nothing has the focus" || Date.now() > deadline) return problem;
    await page.waitForTimeout(50);
  }
}

/** Presses `key` up to `times`, and collects what is wrong with each stop. */
async function walk(page: Page, key: "Tab" | "Shift+Tab", times: number) {
  const problems: string[] = [];
  for (let i = 0; i < times; i++) {
    await page.keyboard.press(key);
    const problem = await settledProblem(page);
    if (problem && problem !== "nothing has the focus") problems.push(problem);
  }
  return problems;
}

/** Opens with Enter, closes with Escape, and the focus is back on the button. */
async function opensAndCloses(page: Page, button: Locator, popup: Locator) {
  await button.press("Enter");
  await expect(popup).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await expect(button).toBeFocused();
}

test("the skip link comes first, shows over the header and moves the focus to the page", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  // A new page starts with the focus on its main part, past the header; the skip link is the
  // first stop before it.
  await expect(page.getByRole("main")).toBeFocused();
  const skip = page.getByRole("link", { name: "Skip to content" });
  await page.getByRole("banner").getByRole("link", { name: "ZAAL" }).press("Shift+Tab");
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  expect(await focusProblem(page)).toBeNull();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page).toHaveURL("/");
});

for (const theme of ["light", "dark", "violet"]) {
  test(`every stop shows its focus in the ${theme} theme`, async ({ page }) => {
    await page.addInitScript((name) => localStorage.setItem("zaal-theme", name), theme);
    for (const [path, ready] of [
      ["/", "First oscillator"],
      ["/browse?tab=live", "Building a synth"],
      ["/@alice", "Synth building, part one"],
    ]) {
      await page.goto(path);
      await expect(page.getByRole("main").getByText(ready).first()).toBeVisible();
      expect(await walk(page, "Tab", 20), path).toEqual([]);
    }
  });
}

for (const [width, viewport] of [
  ["desktop", { width: 1280, height: 500 }],
  ["phone", phone],
] as const) {
  test(`going back up a ${width} page, the focus is not hidden under a fixed bar`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.getByRole("main").getByText("First oscillator")).toBeVisible();
    await page.getByRole("contentinfo").getByRole("link", { name: "Docs" }).focus();
    expect(await walk(page, "Shift+Tab", 30)).toEqual([]);
  });
}

test("the More menu takes the focus, moves with the arrows and gives it back", async ({ page }) => {
  await page.goto("/");
  const button = page.getByRole("button", { name: "More" });
  const menu = page.getByRole("menu", { name: "More" });
  await button.press("Enter");
  await expect(menu.getByRole("menuitem", { name: "About Zaal" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Docs" })).toBeFocused();
  expect(await focusProblem(page)).toBeNull();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
});

test("the sign-in dialog traps the focus and gives it back", async ({ page }) => {
  await page.goto("/");
  const opener = page.getByRole("banner").getByRole("link", { name: "Log in" });
  const dialog = page.getByRole("dialog", { name: "Log in or sign up" });
  await opener.press("Enter");
  await expect(dialog.getByLabel("Email")).toBeFocused();
  for (const key of ["Tab", "Shift+Tab"] as const) {
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press(key);
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
      expect(await focusProblem(page)).toBeNull();
    }
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("Escape and Tab leave the search suggestions", async ({ page }) => {
  await page.goto("/");
  const box = page.getByRole("combobox", { name: "Search Zaal" });
  const list = page.getByRole("listbox", { name: "Suggestions" });
  await box.fill("al");
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(box).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(list).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(list).toBeHidden();
  await expect(box).not.toBeFocused();
});

test("the watch page's popovers close with Escape and give the focus back", async ({ page }) => {
  await page.goto(recording);
  await expect(page.getByText("hello from the replay")).toBeVisible();
  const main = page.getByRole("main");
  await opensAndCloses(
    page,
    main.getByRole("button", { name: "Share" }),
    page.getByRole("dialog", { name: "Share" }),
  );
  await opensAndCloses(
    page,
    main.getByRole("button", { name: "Chat settings" }),
    page.getByRole("dialog", { name: /chat settings/i }),
  );

  const more = main.getByRole("button", { name: /^More about/ });
  await opensAndCloses(page, more, page.getByRole("menu").filter({ hasText: "Report" }));
  // Signed out, Report asks for a sign-in: the focus follows into what opens.
  await more.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Report" })).toBeFocused();
  await page.keyboard.press("Enter");
  const report = page.getByRole("dialog", { name: "Report" });
  await expect(report.getByRole("link", { name: "Sign in" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(report).toBeHidden();
  await expect(more).toBeFocused();
});

test("the player's controls, settings and shortcuts work by keyboard", async ({ page }) => {
  await page.goto(recording);
  await expect(page.getByText("hello from the replay")).toBeVisible();
  const bar = page.getByRole("toolbar", { name: "Player controls" });
  const settings = bar.getByRole("button", { name: /^(Close s|S)ettings$/ });
  const panel = page.getByRole("group", { name: "Player settings" });

  // Tab goes through the bar, and each control shows where it is, on the dark picture too.
  await bar.getByRole("button", { name: /^(Play|Pause)$/ }).focus();
  expect(await walk(page, "Tab", 4)).toEqual([]);
  await opensAndCloses(page, settings, panel);
  await settings.press("Enter");
  await panel.getByRole("radio", { name: "1x", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(panel.getByRole("radio", { name: "1.25x" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(settings).toBeFocused();

  const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await page.keyboard.press("?");
  await expect(shortcuts.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Tab");
  // A modal dialog leaves the page behind it out of reach.
  expect(
    await page.evaluate(
      () =>
        document.activeElement === document.body ||
        !!document.activeElement?.closest("dialog[open]"),
    ),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(shortcuts).toBeHidden();
  await expect(settings).toBeFocused();
});

test("the mature warning is answered by keyboard, and the focus stays on the page", async ({
  page,
}) => {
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
        links: [],
        panels: [],
      },
    }),
  );
  await page.goto(recording);
  const start = page.getByRole("button", { name: "Start watching" });
  await expect(start).toBeFocused();
  expect(await focusProblem(page)).toBeNull();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Go home" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Change mature content settings" })).toBeFocused();
  expect(await focusProblem(page)).toBeNull();
  await start.press("Enter");
  await expect(page.getByRole("toolbar", { name: "Player controls" })).toBeVisible();
  await expect(page.getByRole("main")).toBeFocused();
});
