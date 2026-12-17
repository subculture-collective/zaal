// The top bar's search field (#234): on every React page, it sends the term to the search page.
import { expect, test } from "@playwright/test";
import { signedInFollows } from "./follows.ts";

for (const path of ["/directory.html", "/account.html", "/search.html"]) {
  test(`search field on ${path} goes to the search page by keyboard`, async ({ page }) => {
    await page.goto(path);
    const field = page.getByRole("combobox", { name: "Search Zaal" });
    await expect(field).toBeVisible();
    await field.focus();
    await page.keyboard.type("jazz & more");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/search\.html\?q=jazz\+%26\+more$/);
    await expect(page.getByTestId("search-term")).toHaveText("jazz & more");
    await expect(page.getByRole("combobox", { name: "Search Zaal" })).toBeVisible();
  });
}

test("search field on the watch page and on a phone keeps the header to one row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/");
  const field = page.getByRole("combobox", { name: "Search Zaal" });
  await expect(field).toBeVisible();
  expect((await page.locator(".shell-bar").boundingBox())?.height ?? 0).toBeLessThan(70);
});

// The results page (#243), with GET /api/search answered from the test: the groups, tabs and
// keyboard. The API itself is tested in control/directory.
const found = {
  query: "al",
  suggestions: ["alice"],
  channels: ["alice", "alan", "alma", "alba", "alex"].map((name) => ({
    name,
    broadcast: `${name}.hang`,
    live: name === "alice",
    viewers: name === "alice" ? 2 : 0,
  })),
  live: [{ name: "alice", broadcast: "alice.hang", viewers: 2 }],
  categories: [],
  clips: [
    {
      id: "c1",
      title: "Clutch",
      category: "Chess",
      views: 17,
      created_at: "2020-01-01T00:00:00Z",
      poster: "/api/clips/c1/poster.jpg",
      broadcast: "alice.hang",
      by: "dave",
      duration_ms: 65000,
      page: "/clip.html?id=c1",
    },
  ],
};
const empty = { ...found, suggestions: [], channels: [], live: [], clips: [] };

test("results are grouped, with show more per group and a tab per type", async ({ page }) => {
  await page.route("**/api/search?*", (route) => route.fulfill({ json: found }));
  await page.goto("/search.html?q=al");
  const channels = page.getByRole("region", { name: "Channels" });
  await expect(channels.getByRole("listitem")).toHaveCount(3);
  await page.getByRole("button", { name: /Show more channels/ }).click();
  await expect(channels.getByRole("listitem")).toHaveCount(5);
  await expect(page.getByRole("region", { name: "Clips" }).getByRole("listitem")).toHaveCount(1);

  await page.getByRole("tab", { name: /^Live/ }).click();
  await expect(page).toHaveURL(/tab=live$/);
  await expect(page.getByRole("region", { name: "Channels" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Live now" })).toBeVisible();
  await page.getByRole("tab", { name: "Videos" }).click();
  await expect(page.getByText("Searching past broadcasts is not available yet.")).toBeVisible();
});

test("clip results show the poster and metadata on both tabs", async ({ page }) => {
  await page.route("**/api/search?*", (route) => route.fulfill({ json: found }));
  await page.route("**/api/clips/c1/poster.jpg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"/>',
    }),
  );
  await page.goto("/search.html?q=al");
  const card = page.getByRole("region", { name: "Clips" }).getByRole("listitem");
  await expect(card.locator("img")).toHaveJSProperty("naturalWidth", 640);
  await expect(card.locator(".past-duration")).toHaveText("1:05");
  await page.getByRole("tab", { name: /^Clips/ }).click();
  await expect(card).toContainText("Clutch by dave");
  await expect(card).toContainText("Chess");
  await expect(card).toContainText(/17 views · .* ago/);
  await expect(card.locator(".past-link")).toHaveAttribute("href", "/clip.html?id=c1");
});

test("a term with no results says so and lists related searches", async ({ page }) => {
  await page.route("**/api/search?*", (route) => route.fulfill({ json: empty }));
  await page.route("**/api/directory", (route) =>
    route.fulfill({
      json: { channels: [{ name: "alice", broadcast: "alice.hang", viewers: 1 }] },
    }),
  );
  await page.goto("/search.html?q=zzzz");
  await expect(page.getByTestId("search-empty")).toContainText("Nothing matches zzzz");
  const related = page.getByRole("list", { name: "Related searches" });
  await related.getByRole("link", { name: "alice" }).click();
  await expect(page).toHaveURL(/\/search\.html\?q=alice$/);
});

test("Tab reaches the tabs, and Enter opens the first result", async ({ page }) => {
  await page.route("**/api/search?*", (route) => route.fulfill({ json: found }));
  await page.goto("/search.html?q=al");
  await expect(page.getByRole("region", { name: "Channels" })).toBeVisible();
  await page.getByRole("combobox", { name: "Search Zaal" }).focus();
  const all = page.getByRole("tab", { name: "All" });
  for (let i = 0; i < 12 && !(await all.evaluate((e) => e === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(all).toBeFocused();
  await all.blur();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/channel.html?name=alice");
});

// Suggestions under the top bar's field (#250), with GET /api/search answered from the test.
const suggestFor = (q: string) => ({
  ...found,
  query: q,
  categories: [{ name: "Jazz", slug: "jazz" }],
});

test("suggestions mark live channels, and arrows, Enter and Escape drive them", async ({
  page,
}) => {
  const queries: string[] = [];
  await page.route("**/api/search?*", (route) => {
    queries.push(new URL(route.request().url()).searchParams.get("q") ?? "");
    return route.fulfill({ json: suggestFor("al") });
  });
  await page.goto("/directory.html");
  const field = page.getByRole("combobox", { name: "Search Zaal" });
  await field.click();
  await page.keyboard.type("al");
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(6);
  await expect(field).toHaveAttribute("aria-expanded", "true");
  await expect(options.first()).toContainText("alice");
  await expect(options.first()).toContainText("Live, 2 viewers");
  await expect(options.nth(1)).not.toContainText("Live");
  expect(queries).toEqual(["al"]);

  await page.keyboard.press("ArrowDown");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  const firstId = (await options.first().getAttribute("id")) ?? "";
  await expect(field).toHaveAttribute("aria-activedescendant", firstId);
  await page.keyboard.press("ArrowUp");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(options).toHaveCount(0);
  await expect(field).toHaveValue("al");

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/channel.html?name=alice");
});

test("typing quickly asks once", async ({ page }) => {
  const queries: string[] = [];
  await page.route("**/api/search?*", (route) => {
    queries.push(new URL(route.request().url()).searchParams.get("q") ?? "");
    return route.fulfill({ json: suggestFor("ali") });
  });
  await page.goto("/directory.html");
  await page.getByRole("combobox", { name: "Search Zaal" }).click();
  await page.keyboard.type("ali", { delay: 20 });
  await expect(page.getByRole("listbox").getByRole("option").first()).toBeVisible();
  expect(queries).toEqual(["ali"]);
});

test("recent searches are kept in this browser, and Clear removes them", async ({ page }) => {
  await page.route("**/api/search?*", (route) => route.fulfill({ json: empty }));
  await page.goto("/directory.html");
  const field = page.getByRole("combobox", { name: "Search Zaal" });
  await field.click();
  await page.keyboard.type("jazz");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/q=jazz$/);
  await field.click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveText(["jazzRecent"]);
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(0);
  await field.click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("zaal.recent-searches"))).toBeNull();
});

test("a failed request keeps the typed text and offers a retry", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/search?*", (route) =>
    ++calls === 1
      ? route.fulfill({ status: 500, body: "no" })
      : route.fulfill({ json: suggestFor("al") }),
  );
  await page.goto("/directory.html");
  const field = page.getByRole("combobox", { name: "Search Zaal" });
  await field.click();
  await page.keyboard.type("al");
  await expect(page.getByRole("alert")).toContainText("Cannot load suggestions");
  await expect(field).toHaveValue("al");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("listbox").getByRole("option").first()).toContainText("alice");
  await expect(field).toHaveValue("al");
});

// Each suggestion says what it is (#384), and the last one searches for the typed text.
const kinds = {
  ...found,
  query: "al",
  channels: [
    { name: "alice", broadcast: "alice.hang", live: true, viewers: 12 },
    { name: "alan", broadcast: "alan.hang", live: false, viewers: 0 },
  ],
  categories: [{ name: "Jazz", slug: "jazz", channels: 3, viewers: 41 }],
};

test("suggestions say Channel or Category, with viewers for a live channel", async ({ page }) => {
  await page.route("**/api/search?*", (route) => route.fulfill({ json: kinds }));
  await page.goto("/directory.html");
  await page.getByRole("combobox", { name: "Search Zaal" }).click();
  await page.keyboard.type("al");
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(4);
  await expect(options.nth(0)).toContainText("Channel");
  await expect(options.nth(0)).toContainText("Live, 12 viewers");
  await expect(options.nth(1)).toContainText("Channel");
  await expect(options.nth(1)).not.toContainText("Live");
  await expect(options.nth(2)).toContainText("Category");
  await expect(options.nth(2)).not.toContainText("Live");
  // A screen reader hears the kind too.
  await expect(options.nth(0)).toHaveAccessibleName("alice, Channel, live, 12 viewers");
  await expect(options.nth(1)).toHaveAccessibleName("alan, Channel");
  await expect(options.nth(2)).toHaveAccessibleName("Jazz, Category");
});

test("the last suggestion searches for the typed text, and arrows reach it", async ({ page }) => {
  await page.route("**/api/search?*", (route) => route.fulfill({ json: kinds }));
  await page.goto("/directory.html");
  const field = page.getByRole("combobox", { name: "Search Zaal" });
  await field.click();
  await page.keyboard.type("al");
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options.last()).toHaveText("Search for al");
  await expect(options.last()).toHaveAccessibleName("Search for al");
  await page.keyboard.press("ArrowUp");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await expect(field).toHaveAttribute(
    "aria-activedescendant",
    (await options.last().getAttribute("id")) ?? "",
  );
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/search\.html\?q=al$/);
});

test("a term with no matches still offers to search for it", async ({ page }) => {
  await page.route("**/api/search?*", (route) => route.fulfill({ json: empty }));
  await page.goto("/directory.html");
  await page.getByRole("combobox", { name: "Search Zaal" }).click();
  await page.keyboard.type("zzzz");
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveText(["Search for zzzz"]);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/search\.html\?q=zzzz$/);
});

// An exact channel match leads the results as a card (#384).
const lead = {
  ...kinds,
  query: "alice",
  clips: [],
  live: [{ name: "alice", broadcast: "alice.hang", viewers: 12 }],
};

test("an exact channel match leads as a card with a working Follow button", async ({ page }) => {
  const follows = await signedInFollows(page, []);
  const queries: string[] = [];
  await page.route("**/api/search?*", (route) => {
    queries.push(new URL(route.request().url()).searchParams.get("q") ?? "");
    return route.fulfill({ json: lead });
  });
  await page.goto("/search.html?q=%40ALICE");
  const card = page.getByRole("region", { name: "Best match" });
  await expect(card.getByRole("link", { name: /alice/ })).toHaveAttribute(
    "href",
    "/channel.html?name=alice",
  );
  await expect(card).toContainText("Live, 12 viewers");
  // The "@" is left out of what the API is asked.
  expect(queries.length).toBeGreaterThan(0);
  expect(new Set(queries)).toEqual(new Set(["ALICE"]));
  await card.getByRole("button", { name: "Follow alice" }).click();
  await expect(card.getByRole("button", { name: "Following alice" })).toBeVisible();
  expect(follows.calls).toEqual(["PUT alice"]);
  // The card sits above the groups, and the tabs are the same six.
  await expect(page.getByRole("region", { name: "Channels" })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveText([
    "All",
    "Channels 2",
    "Live 1",
    "Videos",
    "Clips 0",
    "Categories 1",
  ]);
});

test("an offline exact match leads too, and a partial match does not", async ({ page }) => {
  await page.route("**/api/search?*", (route) =>
    route.fulfill({
      json: { ...lead, query: new URL(route.request().url()).searchParams.get("q") },
    }),
  );
  await page.goto("/search.html?q=alan");
  await expect(page.getByRole("region", { name: "Best match" })).toContainText("Offline");
  await page.goto("/search.html?q=ali");
  await expect(page.getByRole("region", { name: "Channels" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Best match" })).toHaveCount(0);
});

test("category results show their live channels and viewers", async ({ page }) => {
  await page.route("**/api/search?*", (route) =>
    route.fulfill({
      json: {
        ...empty,
        categories: [
          { name: "Jazz", slug: "jazz", channels: 3, viewers: 41 },
          { name: "Chess", slug: "chess", channels: 1, viewers: 1 },
          { name: "Go", slug: "go", channels: 0, viewers: 0 },
        ],
      },
    }),
  );
  await page.goto("/search.html?q=j&tab=categories");
  const items = page.getByRole("region", { name: "Categories" }).getByRole("listitem");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("Jazz 3 live channels, 41 viewers");
  await expect(items.nth(1)).toContainText("Chess 1 live channel, 1 viewer");
  await expect(items.nth(2)).toContainText("Go No live channels");
});
