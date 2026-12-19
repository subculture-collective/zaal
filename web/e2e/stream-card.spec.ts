// The live stream card (#383): LIVE and the viewers first, the title in two lines at most, the
// channel and category, up to four tags, Follow, and a slot for a still. One component draws it on
// Browse, a category page, Home and Following. The API is answered by the test.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { followed, signedInFollows } from "./follows.ts";

const longTitle =
  "A very long stream title that keeps going well past two lines so that the card has to cut it short with an ellipsis";

const live = [
  {
    name: "Ann",
    broadcast: "ann.hang",
    viewers: 7,
    started_at: "2026-12-08T10:00:00Z",
    title: longTitle,
    category: "Chess",
    tags: ["one", "two", "three", "four", "five", "six", "seven"],
    language: "",
    mature: false,
  },
  {
    name: "Bo",
    broadcast: "bo.hang",
    viewers: 1,
    started_at: "2026-12-08T11:00:00Z",
    title: "Four tags exactly",
    category: "Chess",
    tags: ["a", "b", "c", "d"],
    language: "",
    mature: false,
  },
  {
    name: "Cy",
    broadcast: "cy.hang",
    viewers: 0,
    started_at: "2026-12-08T12:00:00Z",
    title: "",
    category: "Chess",
    tags: [],
    language: "",
    mature: false,
  },
];

async function answer(page: Page): Promise<void> {
  await page.route("**/api/directory", (route) => route.fulfill({ json: { channels: live } }));
}

const pages: { name: string; url: string; setup?: (page: Page) => Promise<void> }[] = [
  { name: "Browse", url: "/directory.html?tab=live" },
  { name: "a category page", url: "/category.html?name=chess" },
  { name: "Home", url: "/home.html" },
  {
    name: "Following",
    url: "/following.html",
    setup: (page) =>
      signedInFollows(
        page,
        live.map((c) =>
          followed(c.name, { live: true, viewers: c.viewers, title: c.title, tags: c.tags }),
        ),
      ).then(() => undefined),
  },
];

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("not on the page");
  return box;
}

function cardOf(page: Page, name: string): Locator {
  return page
    .getByRole("main")
    .locator(".card")
    .filter({ has: page.getByRole("link", { name, exact: true }) })
    .first();
}

for (const where of pages) {
  test(`on ${where.name}, a card leads with LIVE and the viewers, and keeps Follow`, async ({
    page,
  }) => {
    await answer(page);
    await where.setup?.(page);
    await page.goto(where.url);
    for (const name of ["Ann", "Bo", "Cy"]) {
      const card = cardOf(page, name);
      await expect(card).toBeVisible();
      // In the markup, LIVE and the viewers come before the title and the channel.
      const order = await card.evaluate((node) => {
        const at = (selector: string) => node.querySelector(selector) as Element;
        const before = (a: Element, b: Element) =>
          Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        return {
          liveFirst: before(at(".card-live"), at(".card-title")),
          viewersFirst: before(at(".card-viewers"), at(".card-title")),
          titleThenChannel: before(at(".card-title"), at(".card-meta")),
          channelThenFollow: before(at(".card-meta"), at(".follow-actions")),
        };
      });
      expect(order).toEqual({
        liveFirst: true,
        viewersFirst: true,
        titleThenChannel: true,
        channelThenFollow: true,
      });
      // On the page, they sit over the still's top-left corner, above the title.
      const still = await boxOf(card.locator(".card-still"));
      const chip = await boxOf(card.locator(".card-live"));
      const title = await boxOf(card.locator(".card-title"));
      expect(chip.x).toBeGreaterThanOrEqual(still.x);
      expect(chip.x + chip.width).toBeLessThan(still.x + still.width / 2);
      expect(chip.y).toBeGreaterThanOrEqual(still.y);
      expect(chip.y + chip.height).toBeLessThan(still.y + still.height / 2);
      expect(chip.y).toBeLessThan(title.y);
      await expect(card.locator(".card-live")).toContainText("LIVE");
      // Follow stays: the button, or Following and its bell for a channel the viewer follows.
      await expect(card.locator(".follow-actions")).toHaveCount(1);
      await expect(
        card.getByRole("button", { name: new RegExp(`^Follow(ing)? ${name}$`) }),
      ).toBeVisible();
    }
    await expect(cardOf(page, "Ann").locator(".card-live")).toHaveText("LIVE 7 viewers");
    await expect(cardOf(page, "Bo").locator(".card-live")).toHaveText("LIVE 1 viewer");
  });
}

test("a long title stops at two lines, and the full title is on the link", async ({ page }) => {
  await answer(page);
  await page.goto("/directory.html?tab=live");
  const title = cardOf(page, "Ann").locator(".card-title");
  await expect(title).toHaveText(longTitle);
  await expect(title).toHaveAttribute("title", longTitle);
  const { height, lineHeight, clipped } = await title.evaluate((node) => ({
    height: node.getBoundingClientRect().height,
    lineHeight: Number.parseFloat(getComputedStyle(node).lineHeight),
    clipped: node.scrollHeight > node.clientHeight,
  }));
  expect(clipped).toBe(true);
  expect(height).toBeLessThanOrEqual(lineHeight * 2 + 1);
  expect(height).toBeGreaterThan(lineHeight * 1.5);
  // A short title is one line, and a missing one names the channel.
  const short = cardOf(page, "Bo").locator(".card-title");
  expect(await short.evaluate((node) => node.getBoundingClientRect().height)).toBeLessThan(
    lineHeight * 1.5,
  );
  await expect(cardOf(page, "Cy").locator(".card-title")).toHaveText("Cy is live");
});

test("a card shows at most four tags and counts the rest", async ({ page }) => {
  await answer(page);
  await page.goto("/directory.html?tab=live");
  const many = cardOf(page, "Ann").getByRole("list", { name: "Tags" });
  await expect(many.locator("li:not(.card-tags-more)")).toHaveText(["one", "two", "three", "four"]);
  await expect(many.locator(".card-tags-more")).toHaveText("+3 more tags");
  await expect(many.locator(".card-tags-more")).toHaveCount(1);
  const four = cardOf(page, "Bo").getByRole("list", { name: "Tags" });
  await expect(four.locator("li")).toHaveText(["a", "b", "c", "d"]);
  await expect(four.locator(".card-tags-more")).toHaveCount(0);
  await expect(cardOf(page, "Cy").getByRole("list", { name: "Tags" })).toHaveCount(0);
});

test("the still slot is there with no image, links to the stream and is not read twice", async ({
  page,
}) => {
  await answer(page);
  await page.goto("/directory.html?tab=live");
  const card = cardOf(page, "Ann");
  const still = card.locator(".card-still");
  await expect(still).toHaveAttribute("href", "/?broadcast=ann.hang");
  await expect(still).toHaveAttribute("aria-hidden", "true");
  await expect(still).toHaveAttribute("tabindex", "-1");
  // No image yet: the channel's initial fills the slot, and nothing is a broken image.
  await expect(still.locator("img")).toHaveCount(0);
  await expect(still).toHaveText("A");
  // The slot is 16:9.
  const box = await boxOf(still);
  expect(Math.abs(box.width / box.height - 16 / 9)).toBeLessThan(0.02);
  // One link to the stream for assistive technology: the title's.
  await expect(card.getByRole("link", { name: longTitle })).toHaveCount(1);
  // Pressing the slot, even under the LIVE chip, opens the stream.
  await still.click({ position: { x: 6, y: 6 } });
  await expect(page).toHaveURL("/?broadcast=ann.hang");
});

test("the channel avatar opens the channel", async ({ page }) => {
  await answer(page);
  await page.goto("/directory.html?tab=live");
  await expect(
    cardOf(page, "Ann").getByRole("link", { name: "Open Ann's channel" }),
  ).toHaveAttribute("href", "/channel.html?name=ann");
});

test("the cards fit the page from a phone to a wide screen", async ({ page }) => {
  await answer(page);
  for (const width of [320, 360, 600, 768, 1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/directory.html?tab=live");
    const card = cardOf(page, "Ann");
    await expect(card).toBeVisible();
    const box = await boxOf(card);
    expect(box.width, `card width at ${width}`).toBeGreaterThanOrEqual(220);
    expect(box.width, `card width at ${width}`).toBeLessThanOrEqual(480);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `page overflow at ${width}`).toBeLessThanOrEqual(0);
    // Nothing in the card spills out of it.
    const spills = await card.evaluate((node) => {
      const outer = node.getBoundingClientRect();
      return [...node.querySelectorAll("*")].some((child) => {
        const r = child.getBoundingClientRect();
        return r.width > 0 && (r.right > outer.right + 1 || r.left < outer.left - 1);
      });
    });
    expect(spills, `a child spills at ${width}`).toBe(false);
  }
});

test("the chips are readable in the light, dark and violet themes", async ({ page }) => {
  await answer(page);
  for (const theme of ["light", "dark", "violet"]) {
    await page.addInitScript((value) => localStorage.setItem("zaal-theme", value), theme);
    await page.goto("/directory.html?tab=live");
    await expect(page.locator(":root")).toHaveAttribute("data-theme", theme);
    const card = cardOf(page, "Ann");
    const colours = await card.evaluate((node) => {
      const pick = (selector: string) => {
        const style = getComputedStyle(node.querySelector(selector) as Element);
        return { color: style.color, background: style.backgroundColor };
      };
      return { live: pick(".card-live .live"), viewers: pick(".card-viewers") };
    });
    for (const [name, { color, background }] of Object.entries(colours)) {
      expect(contrast(color, background), `${name} chip in ${theme}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

/** WCAG contrast of two `rgb()` or `rgba()` colours, the second laid over a mid-grey still. */
function contrast(foreground: string, background: string): number {
  const parse = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
  const [br, bg, bb, ba = 1] = parse(background);
  // The still behind the chip is --rule, which is never darker than mid-grey in a light theme and
  // never lighter in a dark one; the chip is nearly opaque, so any backdrop gives the same answer.
  const over = [br, bg, bb].map((c) => c * ba + 128 * (1 - ba));
  const light = (rgb: number[]) => {
    const [r, g, b] = rgb.map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = light(parse(foreground).slice(0, 3));
  const b = light(over);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test("live stills load lazily and change only with the directory URL", async ({ page }) => {
  let still = "/frames/one";
  let viewers = 7;
  const requests: string[] = [];
  await page.route("**/frames/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    if (path === "/frames/broken") return route.abort();
    return route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"/>',
    });
  });
  await page.route("**/api/directory", (route) =>
    route.fulfill({ json: { channels: [{ ...live[0], still, viewers }, live[1]] } }),
  );
  await page.goto("/directory.html?tab=live");
  const card = cardOf(page, "Ann");
  const image = card.locator(".card-still-image");
  await expect(cardOf(page, "Bo").locator(".card-still-initial")).toHaveText("B");
  await expect(image).toHaveAttribute("loading", "lazy");
  await expect(image).toHaveJSProperty("naturalWidth", 640);
  const frame = await boxOf(image);
  expect(frame.width / frame.height).toBeCloseTo(16 / 9, 2);
  const overlay = await boxOf(card.locator(".card-live"));
  expect(overlay.x).toBeGreaterThanOrEqual(frame.x);
  expect(overlay.y).toBeGreaterThanOrEqual(frame.y);
  expect(overlay.x + overlay.width).toBeLessThan(frame.x + frame.width);
  expect(overlay.y + overlay.height).toBeLessThan(frame.y + frame.height);
  viewers++;
  await expect(card.locator(".card-live")).toHaveText("LIVE 8 viewers");
  expect(requests).toEqual(["/frames/one"]);
  still = "/frames/broken";
  await expect(card.locator(".card-still-initial")).toHaveText("A");
  viewers++;
  await expect(card.locator(".card-viewers")).toHaveText("9 viewers");
  still = "/frames/two";
  await expect(image).toHaveAttribute("src", still);
  await expect(image).toHaveJSProperty("naturalWidth", 640);
  expect(requests).toEqual(["/frames/one", "/frames/broken", "/frames/two"]);
});
