// The watch page's layout (#172): live channels on the left, the video with the channel's row
// under it, chat in a column on the right whose width the viewer sets, theater mode, and one
// column on a phone. With SCREENSHOTS set to a folder, it also saves the page in each theme.
import { expect, type Page, test } from "@playwright/test";
import { openGroup } from "./settings-menu.ts";
import { bar, openMore } from "./topbar.ts";

const playing = async (page: Page) =>
  expect(page.locator("#status")).toHaveText(/behind live$/, { timeout: 30_000 });

test("desktop: channels, video and chat side by side; chat width and collapse are kept", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?broadcast=test.hang");
  await playing(page);
  const rail = page.getByRole("navigation", { name: "Live channels" });
  const video = page.locator(".player-frame");
  const chat = page.getByRole("complementary", { name: "Stream chat" });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("test");

  const [r, v, c] = await Promise.all([rail, video, chat].map((part) => part.boundingBox()));
  expect(r && v && c).toBeTruthy();
  if (!r || !v || !c) return;
  expect(r.x + r.width).toBeLessThanOrEqual(v.x + 1);
  expect(v.x + v.width).toBeLessThanOrEqual(c.x + 1);
  expect(c.height).toBeGreaterThan(700);

  // The handle sets chat's width with the keys and by dragging, and the width is kept.
  const handle = page.getByRole("separator", { name: "Chat width" });
  await expect(handle).toHaveAttribute("aria-valuenow", "340");
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(handle).toHaveAttribute("aria-valuenow", "380");
  const box = await handle.boundingBox();
  if (!box) throw new Error("no handle");
  await page.mouse.move(box.x + box.width / 2, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 100, box.y + 300, { steps: 5 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute("aria-valuenow", "480");
  expect(Math.round((await page.locator(".watch-chat-slot").boundingBox())?.width ?? 0)).toBe(480);
  await page.reload();
  await expect(handle).toHaveAttribute("aria-valuenow", "480");

  // Collapsing chat gives the video the width, and stays collapsed after a reload.
  const before = (await video.boundingBox())?.width ?? 0;
  await page.getByRole("button", { name: "Collapse chat" }).click();
  await expect(chat).toBeHidden();
  expect((await video.boundingBox())?.width ?? 0).toBeGreaterThan(before + 400);
  await page.reload();
  await expect(chat).toBeHidden();
  await page.getByRole("button", { name: "Expand chat" }).click();
  await expect(chat).toBeVisible();

  // The channel list opens to names.
  await page.getByRole("button", { name: "Expand the channel list" }).click();
  await expect(rail.getByRole("heading", { name: "Live channels" })).toBeVisible();
});

test("chat settings open from the chat header and are kept", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?broadcast=test.hang");
  const chat = page.getByRole("complementary", { name: "Stream chat" });
  await chat.getByRole("button", { name: "Chat settings" }).click();
  const menu = chat.getByRole("dialog", { name: "Chat settings" });
  await expect(menu).toBeVisible();
  // The panel opens under the header and inside the column.
  const [column, panel] = await Promise.all([chat.boundingBox(), menu.boundingBox()]);
  expect(column && panel).toBeTruthy();
  if (!column || !panel) return;
  expect(panel.x).toBeGreaterThanOrEqual(column.x);
  expect(panel.x + panel.width).toBeLessThanOrEqual(column.x + column.width + 1);
  await openGroup(menu, "Appearance");
  await menu.getByLabel("Compact rows").check();
  await page.reload();
  await expect(page.locator("#chat-log")).toHaveClass(/compact/);
});

test("theater mode fills the window with the video beside chat", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?broadcast=test.hang");
  await playing(page);
  await page.keyboard.press("t");
  await expect(page.locator(".shell-bar")).toBeHidden();
  await expect(page.getByRole("navigation", { name: "Live channels" })).toBeHidden();
  await expect(page.getByRole("complementary", { name: "Stream chat" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Leave theater mode" })).toBeAttached();
  await page.keyboard.press("t");
  await expect(page.locator(".shell-bar")).toBeVisible();
});

test("phone: one column with chat under the video and no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/?broadcast=test.hang");
  await playing(page);
  const video = await page.locator(".player-frame").boundingBox();
  const chat = await page.getByRole("complementary", { name: "Stream chat" }).boundingBox();
  expect(video && chat).toBeTruthy();
  if (!video || !chat) return;
  expect(chat.y).toBeGreaterThanOrEqual(video.y + video.height);
  // Chat follows the section tabs directly, and the header keeps to one row.
  const row = await page.locator(".watch-phone-tabs").boundingBox();
  expect(row && Math.abs(chat.y - (row.y + row.height))).toBeLessThan(2);
  expect((await page.locator(".shell-bar").boundingBox())?.height ?? 0).toBeLessThan(70);
  const tabs = page.getByRole("navigation", { name: "Pages" });
  await expect(tabs).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const end = await page.getByRole("complementary", { name: "Stream chat" }).boundingBox();
  expect(end && end.y + end.height).toBeLessThanOrEqual((await tabs.boundingBox())?.y ?? 0);
  await bar(page).getByLabel("Theme").selectOption("dark");
  await expect(page.locator(":root")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

// The top bar (#381): Following and Browse with the current page marked, a More menu with the
// rest and the theme choice, and a bar that stays at the top. The API is answered by the test.
async function quiet(page: Page): Promise<void> {
  await page.route("**/api/directory", (route) => route.fulfill({ json: { channels: [] } }));
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: { error: "signed out" } }),
  );
}

test("old Home links keep their query and About Zaal leads back to Home", async ({ page }) => {
  await quiet(page);
  await page.goto("/home.html?from=bookmark");
  await expect(page).toHaveURL("/?from=bookmark");
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  await expect(page.locator(".shell-bar .brand")).toHaveAttribute("href", "/");
  const { menu } = await openMore(page);
  await menu.getByRole("menuitem", { name: "About Zaal" }).click();
  await expect(page).toHaveURL("/about");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://zaal.subcult.tv/about",
  );
  await page.getByRole("link", { name: "Watch who's live" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
});

test("the bar has Following and Browse, and marks the page you are on", async ({ page }) => {
  await quiet(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const links = bar(page).getByRole("navigation", { name: "Main" }).getByRole("link");
  const current = async () =>
    links.evaluateAll((all) =>
      all.filter((a) => a.getAttribute("aria-current") === "page").map((a) => a.textContent),
    );
  for (const [path, marked] of [
    ["/following.html", ["Following"]],
    ["/directory.html", ["Browse"]],
    ["/category.html?name=chess", ["Browse"]],
    ["/account.html", []],
    ["/", []],
  ] as const) {
    await page.goto(path);
    await expect(links).toHaveText(["Following", "Browse"]);
    await expect(links.first()).toHaveAttribute("href", "/following.html");
    await expect(links.last()).toHaveAttribute("href", "/directory.html");
    expect(await current(), path).toEqual(marked);
  }
  // The mark is visible, not only in the markup: the current link is underlined, the other is not.
  await page.goto("/directory.html");
  const lines = await links.evaluateAll((all) =>
    all.map((a) => getComputedStyle(a).textDecorationLine),
  );
  expect(lines).toEqual(["none", "underline"]);
  // The old links are gone from the bar.
  await expect(bar(page).getByRole("link", { name: "About Zaal" })).toHaveCount(0);
  await expect(bar(page).getByRole("link", { name: "Account" })).toHaveCount(0);
  await expect(bar(page).getByRole("combobox", { name: "Theme" })).toHaveCount(0);
});

test("More lists About Zaal, Docs, Source, Support and the theme, and closes on Escape", async ({
  page,
}) => {
  await quiet(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  const { button, menu } = await openMore(page);
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveText(["About Zaal", "Docs", "Source", "Support"]);
  await expect(items).toHaveCount(4);
  const hrefs = await items.evaluateAll((all) => all.map((a) => a.getAttribute("href")));
  expect(hrefs).toEqual([
    "/about",
    "/docs/",
    "https://github.com/subculture-collective/zaal",
    "https://subcult.tv/support",
  ]);
  await expect(menu.getByRole("menuitemradio")).toHaveText(["Auto", "Light", "Dark", "Violet"]);

  // Opening puts focus on the first item; the arrows move and wrap.
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitemradio", { name: "Violet" })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitemradio", { name: "Violet" })).toBeFocused();

  // The theme changes from the menu and is kept.
  await menu.getByRole("menuitemradio", { name: "Light" }).click();
  await expect(page.locator(":root")).toHaveAttribute("data-theme", "light");
  await expect(menu.getByRole("menuitemradio", { name: "Light" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await menu.getByRole("menuitemradio", { name: "Violet" }).click();
  await expect(page.locator(":root")).toHaveAttribute("data-theme", "violet");
  await expect(menu).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(page.locator(":root")).toHaveAttribute("data-theme", "violet");

  // From the closed button, the down arrow opens it again.
  await bar(page).getByRole("button", { name: "More", exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menu", { name: "More" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Docs" }).click();
  await expect(page).toHaveURL("/docs/");
});

test("at 390 px the bar fits on one row, without More", async ({ page }) => {
  await quiet(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/directory.html", "/following.html", "/account.html"]) {
    await page.goto(path);
    await expect(bar(page)).toBeVisible();
    const box = await bar(page).boundingBox();
    expect(box?.height ?? 0, path).toBeLessThan(60);
    // The account page's own form is 13 px too wide on a phone, with or without the bar.
    if (path !== "/account.html") {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        path,
      ).toBe(true);
    }
    // Nothing in the bar leaves it.
    const outside = await bar(page).evaluate((el) => {
      const right = el.getBoundingClientRect().right;
      return Array.from(el.children).filter((child) => child.getBoundingClientRect().right > right)
        .length;
    });
    expect(outside, path).toBe(0);
  }
  await expect(bar(page).getByRole("button", { name: "More", exact: true })).toBeHidden();
  await expect(page.locator('.phone-tabs [aria-current="page"]')).toHaveText("Profile");
});

test("screenshots in each theme", async ({ page }) => {
  const folder = process.env.SCREENSHOTS;
  test.skip(!folder, "SCREENSHOTS is not set");
  for (const [width, height, size] of [
    [1440, 900, "desktop"],
    [390, 844, "phone"],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const theme of ["light", "dark", "violet"]) {
      await page.addInitScript((choice) => localStorage.setItem("zaal-theme", choice), theme);
      await page.goto("/?broadcast=test.hang");
      await playing(page);
      await page.waitForTimeout(3_500);
      await page.screenshot({ path: `${folder}/watch-${size}-${theme}.png` });
    }
  }
});
