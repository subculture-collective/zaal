// The left sidebar (#240) on the directory and channel pages: Home, Browse and the live channels,
// icons alone when collapsed, the choice kept across a reload, and none on a phone. The watch
// page keeps its own channel rail. The directory is answered by the test, so no stream is needed.
// A channel row shows a hover card in place of a native tooltip (#402).
import { expect, type Page, test } from "@playwright/test";
import { followed, signedInFollows } from "./follows.ts";

async function answer(page: Page): Promise<void> {
  await page.route("**/api/directory", (route) =>
    route.fulfill({
      json: { channels: [{ name: "Alice", broadcast: "alice.hang", viewers: 3 }] },
    }),
  );
}

test("lists Home, Browse and the live channels, and collapses to icons for good", async ({
  page,
}) => {
  await answer(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  await expect(side.getByRole("link", { name: "Home" })).toBeVisible();
  await expect(side.getByRole("link", { name: "Browse" })).toHaveAttribute("aria-current", "page");
  const alice = side.getByRole("link", { name: "Alice" });
  await expect(alice).toHaveAttribute("href", "/?broadcast=alice.hang");
  await expect(side.getByRole("heading", { name: "Live channels" })).toBeVisible();
  const open = (await side.boundingBox())?.width ?? 0;
  expect(open).toBeGreaterThan(200);

  await side.getByRole("button", { name: "Collapse the sidebar" }).click();
  await expect(side.getByRole("button", { name: "Expand the sidebar" })).toBeVisible();
  await expect(side.locator(".side-name")).toHaveCount(0);
  expect((await side.boundingBox())?.width ?? 0).toBeLessThan(80);
  // Each link keeps its name for a screen reader.
  await expect(side.getByRole("link", { name: "Browse" })).toBeVisible();
  await expect(alice).toBeVisible();

  await page.reload();
  await expect(side.getByRole("button", { name: "Expand the sidebar" })).toBeVisible();
  expect((await side.boundingBox())?.width ?? 0).toBeLessThan(80);
  await side.getByRole("button", { name: "Expand the sidebar" }).click();
  await expect(side.locator(".side-name").first()).toBeVisible();
});

test("the channel page has it, and it follows the same choice", async ({ page }) => {
  await answer(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  await side.getByRole("button", { name: "Collapse the sidebar" }).click();
  await page.goto("/channel.html?name=alice");
  await expect(side.getByRole("button", { name: "Expand the sidebar" })).toBeVisible();
});

test("a phone keeps the compact page with no sidebar", async ({ page }) => {
  await answer(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/directory.html");
  await expect(page.getByRole("heading", { name: "Browse", level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeHidden();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("the watch page has its own rail and no sidebar", async ({ page }) => {
  await answer(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?broadcast=test.hang");
  await expect(page.getByRole("navigation", { name: "Live channels" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toHaveCount(0);
});

// Signed in, the sidebar lists the channels the viewer follows instead (#252).
test("signed in, it lists the followed channels, live first, and a channel that goes live moves up", async ({
  page,
}) => {
  await answer(page);
  const follows = await signedInFollows(page, [
    followed("Alice", { live: true, viewers: 3, category: "Chess" }),
    followed("Bob", { last_live_at: "2026-12-01T10:00:00Z" }),
  ]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  await expect(side.getByRole("heading", { name: "Followed channels" })).toBeVisible();
  const list = side.getByRole("list", { name: "Followed channels in the sidebar" });
  const entries = list.getByRole("link");
  // Bob is offline, so he waits behind Show more.
  await expect(entries).toHaveCount(1);
  await expect(entries.first()).toContainText("Alice");
  await expect(entries.first()).toContainText("Chess");
  await expect(entries.first()).toContainText("3");
  await expect(entries.first()).toHaveAttribute("href", "/?broadcast=alice.hang");
  await side.getByRole("button", { name: "Show more" }).click();
  await expect(entries).toHaveCount(2);
  await expect(entries.last()).toHaveAttribute("href", "/channel.html?name=bob");
  // Alice is the only live channel and is already listed above.
  await expect(side.getByRole("heading", { name: "Live channels" })).toHaveCount(0);

  // Within one refresh (10 s) Bob goes live with more viewers than Alice; the control plane
  // lists the most watched first.
  follows.list = [
    followed("Bob", { live: true, viewers: 9, category: "Jazz" }),
    followed("Alice", { live: true, viewers: 3, category: "Chess" }),
  ];
  await expect(entries.first()).toContainText("Bob", { timeout: 15_000 });
  await expect(entries.first()).toContainText("Jazz");

  // It collapses with the sidebar, and each link keeps its name.
  await side.getByRole("button", { name: "Collapse the sidebar" }).click();
  await expect(list.locator(".side-name")).toHaveCount(0);
  await expect(list.getByRole("link", { name: /Bob/ })).toBeVisible();
});

test("signed in with no follows, it says how to follow", async ({ page }) => {
  await answer(page);
  await signedInFollows(page, []);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toContainText(
    "Follow a channel to see it here",
  );
});

/** Fourteen live channels, the first with the most viewers, and fifteen offline ones. */
function crowd() {
  const name = (prefix: string, i: number) => `${prefix}${String(i + 1).padStart(2, "0")}`;
  return [
    ...Array.from({ length: 14 }, (_, i) =>
      followed(name("Live", i), { live: true, viewers: 100 - i, category: "Chess" }),
    ),
    ...Array.from({ length: 15 }, (_, i) => followed(name("Rest", i))),
  ];
}

test("lists up to 10 live channels, then Show more reveals dimmed offline rows and Show less hides them", async ({
  page,
}) => {
  await answer(page);
  await signedInFollows(page, crowd());
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  await expect(side.getByRole("heading", { name: "Followed channels" })).toBeVisible();
  const list = side.getByRole("list", { name: "Followed channels in the sidebar" });
  const rows = list.getByRole("link");
  const more = list.getByRole("button", { name: "Show more" });
  const less = list.getByRole("button", { name: "Show less" });

  // The first view: the 10 most watched live channels, nothing offline, no Show less.
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText("Live01");
  await expect(rows.last()).toContainText("Live10");
  await expect(list.getByText("Offline")).toHaveCount(0);
  await expect(less).toHaveCount(0);

  // Show more adds the next 10 rows: the other 4 live channels, then offline ones by name.
  await more.click();
  await expect(rows).toHaveCount(20);
  await expect(rows.nth(13)).toContainText("Live14");
  const first = rows.nth(14);
  await expect(first).toContainText("Rest01");
  await expect(first).toContainText("Offline");
  await expect(first).toHaveAttribute("href", "/channel.html?name=rest01");
  await expect(list.getByText("Offline")).toHaveCount(6);
  // Dimmed: the avatar is faded and the name is the quiet colour, not the ink of a live row.
  expect(await first.locator(".side-badge").evaluate((el) => getComputedStyle(el).opacity)).toBe(
    "0.55",
  );
  const color = (row: typeof first) =>
    row.locator(".side-name").evaluate((el) => getComputedStyle(el).color);
  expect(await color(first)).not.toBe(await color(rows.first()));
  await expect(less).toBeVisible();

  // Pressing it again reveals the rest, and Show more goes with nothing left; focus moves to
  // Show less instead of being lost.
  await more.click();
  await expect(rows).toHaveCount(29);
  await expect(more).toHaveCount(0);
  await expect(less).toBeFocused();

  // Show less returns to the first view, and focus moves to Show more.
  await less.click();
  await expect(rows).toHaveCount(10);
  await expect(less).toHaveCount(0);
  await expect(more).toBeFocused();
});

test("Show more and Show less work from the keyboard", async ({ page }) => {
  await answer(page);
  await signedInFollows(page, crowd());
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  const list = page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("list", { name: "Followed channels in the sidebar" });
  const rows = list.getByRole("link");
  await list.getByRole("button", { name: "Show more" }).focus();
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(20);
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(29);
  const less = list.getByRole("button", { name: "Show less" });
  await expect(less).toBeFocused();
  await page.keyboard.press("Space");
  await expect(rows).toHaveCount(10);
  await expect(list.getByRole("button", { name: "Show more" })).toBeFocused();
});

test("with no one live the offline channels wait behind Show more", async ({ page }) => {
  await answer(page);
  await signedInFollows(page, [followed("Bob"), followed("Cy")]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  const list = side.getByRole("list", { name: "Followed channels in the sidebar" });
  await expect(list).toContainText("No one you follow is live");
  await expect(list.getByRole("link")).toHaveCount(0);
  await list.getByRole("button", { name: "Show more" }).click();
  await expect(list.getByRole("link")).toHaveCount(2);
  await expect(list.getByText("Offline")).toHaveCount(2);
});

test("the collapsed rail keeps the avatars of up to 10 live channels, with no Show more", async ({
  page,
}) => {
  await answer(page);
  await signedInFollows(page, crowd());
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  await side.getByRole("button", { name: "Collapse the sidebar" }).click();
  const list = side.getByRole("list", { name: "Followed channels in the sidebar" });
  await expect(list.getByRole("link")).toHaveCount(10);
  await expect(list.getByRole("link", { name: /Rest01/ })).toHaveCount(0);
  await expect(side.getByRole("button", { name: /Show (more|less)/ })).toHaveCount(0);
  expect((await side.boundingBox())?.width ?? 0).toBeLessThan(80);
});

// The header stays at the top (#381), and the sidebar sits under it however far the page scrolls.
test("the bar stays at the top while the page scrolls, with the sidebar just under it", async ({
  page,
}) => {
  await page.route("**/api/directory", (route) =>
    route.fulfill({
      json: {
        channels: Array.from({ length: 60 }, (_, i) => ({
          name: `Chan${i}`,
          broadcast: `chan${i}.hang`,
          viewers: 60 - i,
          title: `Stream ${i}`,
          category: "Chess",
          tags: [],
          language: "",
          mature: false,
          started_at: "2026-12-08T10:00:00Z",
        })),
      },
    }),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html?tab=live");
  const bar = page.locator(".shell-bar");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  // The list shows a page of cards at a time; wait until the page is long enough to scroll.
  await expect(page.locator(".cards > li").first()).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight))
    .toBeGreaterThan(1000);

  const edges = async () => {
    const [b, s] = await Promise.all([bar.boundingBox(), side.boundingBox()]);
    expect(b && s).toBeTruthy();
    return { barTop: b?.y ?? NaN, barBottom: (b?.y ?? 0) + (b?.height ?? 0), sideTop: s?.y ?? NaN };
  };
  const before = await edges();
  expect(before.barTop).toBe(0);
  expect(before.sideTop).toBeCloseTo(before.barBottom, 0);

  for (const y of [400, 900, 100_000]) {
    await page.evaluate((to) => window.scrollTo(0, to), y);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
    const now = await edges();
    expect(now.barTop).toBe(0);
    expect(now.sideTop).toBeCloseTo(now.barBottom, 0);
  }
  // The sidebar's own list scrolls inside the space under the bar.
  const room = await side.evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight);
  expect(room).toBe(true);

  // A menu opened from the bar covers the page that scrolled under it.
  await page.getByRole("button", { name: "More", exact: true }).click();
  const menu = page.getByRole("menu", { name: "More" });
  const point = await menu.getByRole("menuitem").first().boundingBox();
  expect(point).toBeTruthy();
  const top = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.closest("[role=menu]") !== null,
    [(point?.x ?? 0) + 5, (point?.y ?? 0) + 5],
  );
  expect(top).toBe(true);
});

// The hover card beside a channel row (#402).

const endgames = "Endgames with a rook and a pawn against a lone king";
const rows = (page: Page) =>
  page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("list", { name: "Followed channels in the sidebar" });
const collapse = (page: Page) =>
  page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("button", { name: "Collapse the sidebar" })
    .click();

async function withCards(page: Page): Promise<void> {
  await answer(page);
  await signedInFollows(page, [
    followed("Alice", { live: true, viewers: 3, category: "Chess", title: endgames }),
    followed("Bob", { category: "Jazz", last_live_at: "2026-12-01T10:00:00Z" }),
  ]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
}

for (const collapsed of [false, true]) {
  test(`hovering a live row shows its card with the channel, category, title and viewers, ${collapsed ? "collapsed" : "expanded"}`, async ({
    page,
  }) => {
    await withCards(page);
    if (collapsed) await collapse(page);
    const alice = rows(page).getByRole("link", { name: /Alice/ });
    await alice.hover();
    const card = page.getByRole("tooltip");
    await expect(card).toBeVisible();
    await expect(card.getByText("Alice", { exact: true })).toBeVisible();
    await expect(card).toContainText("Chess");
    await expect(card).toContainText(endgames);
    await expect(card).toContainText("3 viewers");
    // It sits to the right of the row, level with it.
    const row = await alice.boundingBox();
    const box = await card.boundingBox();
    expect(box?.x ?? 0).toBeGreaterThanOrEqual((row?.x ?? 0) + (row?.width ?? 0));
    expect(Math.abs((box?.y ?? 0) - (row?.y ?? 0))).toBeLessThan(2);
    // The row is described by the card, and keeps the channel for its name.
    await expect(alice).toHaveAttribute("aria-describedby", (await card.getAttribute("id")) ?? "");
    await expect(alice).toHaveAccessibleName(/^Alice/);
    // The card does not hold the focus or a place in the tab order.
    await expect(card).not.toHaveAttribute("tabindex", /.*/);
    await expect(alice).not.toBeFocused();
    // Leaving closes it.
    await page.mouse.move(700, 400);
    await expect(card).toBeHidden();
    await expect(alice).not.toHaveAttribute("aria-describedby", /.*/);
  });
}

test("an offline row's card says Offline and keeps what is known", async ({ page }) => {
  await withCards(page);
  await page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("button", { name: "Show more" })
    .click();
  await rows(page).getByRole("link", { name: /Bob/ }).hover();
  const card = page.getByRole("tooltip");
  await expect(card).toBeVisible();
  await expect(card.getByText("Bob", { exact: true })).toBeVisible();
  await expect(card).toContainText("Jazz");
  await expect(card).toContainText("Offline");
  await expect(card).not.toContainText("viewer");
});

test("the card of a channel with no title or category shows just the channel and its state", async ({
  page,
}) => {
  await answer(page);
  await signedInFollows(page, [followed("Cy", { live: true, viewers: 1 })]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  await rows(page).getByRole("link", { name: /Cy/ }).hover();
  const card = page.getByRole("tooltip");
  await expect(card).toContainText("1 viewer");
  await expect(card.locator(".side-card-title, .side-card-category")).toHaveCount(0);
});

test("a visitor who is not signed in gets the card from the directory's title and category", async ({
  page,
}) => {
  await page.route("**/api/directory", (route) =>
    route.fulfill({
      json: {
        channels: [
          {
            name: "Alice",
            broadcast: "alice.hang",
            viewers: 3,
            title: endgames,
            category: "Chess",
            tags: [],
            language: "",
            mature: false,
          },
        ],
      },
    }),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  await page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("link", { name: "Alice" })
    .hover();
  const card = page.getByRole("tooltip");
  await expect(card).toContainText("Chess");
  await expect(card).toContainText(endgames);
  await expect(card).toContainText("3 viewers");
});

test("keyboard focus shows the card, Escape hides it and keeps the focus on the row", async ({
  page,
}) => {
  await withCards(page);
  const side = page.getByRole("navigation", { name: "Sidebar" });
  const alice = rows(page).getByRole("link", { name: /Alice/ });
  const card = page.getByRole("tooltip");
  await side.getByRole("link", { name: "Browse" }).focus();
  await page.keyboard.press("Tab");
  // Home, Browse, then the sidebar's own heading is not a stop: the next stop is Alice.
  await expect(alice).toBeFocused();
  await expect(card).toBeVisible();
  await expect(card).toContainText("Chess");
  await expect(alice).toHaveAttribute("aria-describedby", (await card.getAttribute("id")) ?? "");
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(alice).toBeFocused();
  // Tabbing on and back shows it again; the card itself is never a stop.
  await page.keyboard.press("Tab");
  await expect(alice).not.toBeFocused();
  await expect(card).toBeHidden();
  await page.keyboard.press("Shift+Tab");
  await expect(alice).toBeFocused();
  await expect(card).toBeVisible();
});

test("keyboard focus shows the card on the collapsed rail too", async ({ page }) => {
  await withCards(page);
  await collapse(page);
  const alice = rows(page).getByRole("link", { name: /Alice/ });
  await alice.focus();
  await expect(page.getByRole("tooltip")).toContainText("3 viewers");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toBeHidden();
  await expect(alice).toBeFocused();
});

test("Escape closes a card opened by the pointer", async ({ page }) => {
  await withCards(page);
  await rows(page).getByRole("link", { name: /Alice/ }).hover();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toBeHidden();
});

test("the pointer can move onto the card and the card stays", async ({ page }) => {
  await withCards(page);
  await rows(page).getByRole("link", { name: /Alice/ }).hover();
  const card = page.getByRole("tooltip");
  await expect(card).toBeVisible();
  await card.hover();
  await page.waitForTimeout(500);
  await expect(card).toBeVisible();
  await page.mouse.move(700, 600);
  await expect(card).toBeHidden();
});

test("channel rows carry no native title tooltip, expanded or collapsed", async ({ page }) => {
  await withCards(page);
  await page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("button", { name: "Show more" })
    .click();
  await expect(rows(page).getByRole("link")).toHaveCount(2);
  await expect(rows(page).locator("[title]")).toHaveCount(0);
  await collapse(page);
  await expect(rows(page).getByRole("link")).toHaveCount(1);
  await expect(rows(page).locator("[title]")).toHaveCount(0);
});

test("a long title is cut at two lines", async ({ page }) => {
  await answer(page);
  await signedInFollows(page, [
    followed("Alice", { live: true, viewers: 3, title: "A very long title ".repeat(30) }),
  ]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  await rows(page).getByRole("link", { name: /Alice/ }).hover();
  const title = page.getByRole("tooltip").locator(".side-card-title");
  await expect(title).toBeVisible();
  const { shown, lineHeight, full } = await title.evaluate((el) => ({
    shown: el.clientHeight,
    lineHeight: Number.parseFloat(getComputedStyle(el).lineHeight),
    full: el.scrollHeight,
  }));
  expect(full).toBeGreaterThan(shown);
  expect(shown).toBeLessThanOrEqual(lineHeight * 2 + 1);
});

test("the card of the last row stays inside a short window", async ({ page }) => {
  await answer(page);
  await signedInFollows(
    page,
    Array.from({ length: 10 }, (_, i) =>
      followed(`Live${String(i + 1).padStart(2, "0")}`, {
        live: true,
        viewers: 100 - i,
        category: "Chess",
        title: endgames,
      }),
    ),
  );
  const height = 420;
  await page.setViewportSize({ width: 1280, height });
  await page.goto("/directory.html");
  const last = rows(page).getByRole("link", { name: /Live10/ });
  await last.scrollIntoViewIfNeeded();
  await last.hover();
  const card = page.getByRole("tooltip");
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(height);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1280);
});

test("signed-in discovery excludes follows and ranks categories across all streams", async ({
  page,
}) => {
  const channels = crowd()
    .slice(0, 12)
    .map((row, i) => ({ ...row, category: i === 11 ? "Game 0" : `Game ${i}` }));
  await signedInFollows(page, [channels[0]]);
  await page.route("**/api/directory", (route) => route.fulfill({ json: { channels } }));
  await page.goto("/directory.html");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  const live = side.getByRole("list", { name: "Live channels in the sidebar" });
  const categories = side.getByRole("list", { name: "Categories in the sidebar" });
  await expect(live.getByRole("link")).toHaveCount(10);
  await expect(live).not.toContainText("Live01");
  await expect(categories.getByRole("link")).toHaveCount(5);
  const top = categories.getByRole("link").first();
  await expect(top).toHaveAttribute("href", "/category.html?name=game-0");
  await expect(top).toContainText("189");
  await live.getByText("Show more").click();
  await expect(live.getByRole("link")).toHaveCount(11);
  await categories.getByText("Show more").click();
  await expect(categories.getByRole("link")).toHaveCount(10);
  await categories.getByText("Show less").click();
  await expect(categories.getByRole("link")).toHaveCount(5);
  await side.getByRole("button", { name: "Collapse the sidebar" }).click();
  await expect(live).toHaveCount(0);
  await expect(categories).toHaveCount(0);
});
