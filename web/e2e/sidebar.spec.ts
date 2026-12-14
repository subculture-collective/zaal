// The left sidebar (#240) on the directory and channel pages: Home, Browse and the live channels,
// icons alone when collapsed, the choice kept across a reload, and none on a phone. The watch
// page keeps its own channel rail. The directory is answered by the test, so no stream is needed.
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
  await expect(page.getByRole("heading", { name: "Live channels", level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeHidden();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("the watch page has its own rail and no sidebar", async ({ page }) => {
  await answer(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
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
  // The live channels are not listed under their own heading.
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
  await page.goto("/directory.html");
  const bar = page.locator(".shell-bar");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  await expect(page.getByRole("main").getByRole("listitem").first()).toBeVisible();

  const edges = async () => {
    const [b, s] = await Promise.all([bar.boundingBox(), side.boundingBox()]);
    expect(b && s).toBeTruthy();
    return { barTop: b?.y ?? NaN, barBottom: (b?.y ?? 0) + (b?.height ?? 0), sideTop: s?.y ?? NaN };
  };
  const before = await edges();
  expect(before.barTop).toBe(0);
  expect(before.sideTop).toBeCloseTo(before.barBottom, 0);

  for (const y of [400, 1500, 100_000]) {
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
