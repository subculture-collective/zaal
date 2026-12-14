// The Following page's tabs (#393): Overview, Live, Videos and Channels, kept in the URL. The
// follows and the videos are answered by the test; control/vod's tests cover which videos the
// server picks.
import { expect, type Page, test } from "@playwright/test";
import { followed, signedInFollows } from "./follows.ts";

const day = 86_400_000;

const follows = () => [
  followed("Alice", {
    live: true,
    viewers: 3,
    started_at: "2026-12-08T10:00:00Z",
    title: "Any% tonight",
    category: "Speedrunning",
  }),
  followed("Bob", { last_live_at: new Date(Date.now() - 3 * day).toISOString() }),
  followed("Cleo", { live: true, viewers: 1, title: "Quiet hour", category: "Chess" }),
  followed("Dan"),
];

// What GET /api/following/videos answers: newest first, a recording and a clip of followed channels.
const videos = [
  {
    kind: "recording",
    id: "20261207T080000Z",
    broadcast: "bob.hang",
    channel: "Bob",
    title: "Rook endgames",
    category: "Chess",
    at: "2026-12-07T08:00:00Z",
    duration_ms: 3_725_000,
    views: 3,
    page: "/?broadcast=bob.hang&recording=20261207T080000Z",
  },
  {
    kind: "clip",
    id: "aaaaaaaaaaaa",
    broadcast: "alice.hang",
    channel: "Alice",
    title: "",
    by: "Viewer_9",
    at: "2026-12-06T12:00:00Z",
    duration_ms: 25_000,
    views: 1,
    page: "/clip.html?id=aaaaaaaaaaaa",
  },
  {
    kind: "recording",
    id: "20261205T210000Z",
    broadcast: "alice.hang",
    channel: "Alice",
    title: "",
    at: "2026-12-05T21:00:00Z",
    duration_ms: 600_000,
    views: 0,
    page: "/?broadcast=alice.hang&recording=20261205T210000Z",
  },
];

/** Signs in with these follows, answers the videos, and counts the requests for them. */
async function signedIn(page: Page, list = follows(), answer: unknown[] = videos) {
  await page.route("**/api/directory", (route) => route.fulfill({ json: { channels: [] } }));
  const state = await signedInFollows(page, list);
  const asked = { videos: 0 };
  await page.route("**/api/following/videos", (route) => {
    asked.videos++;
    return route.fulfill({ json: { videos: answer } });
  });
  return { state, asked };
}

const tabs = (page: Page) => page.getByRole("navigation", { name: "Following sections" });

test("the page has four tabs, and with no tab it is today's page", async ({ page }) => {
  const { asked } = await signedIn(page);
  await page.goto("/following.html");
  await expect(tabs(page).getByRole("link")).toHaveText(["Overview", "Live", "Videos", "Channels"]);
  await expect(tabs(page).getByRole("link", { name: "Overview" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(tabs(page).locator("[aria-current]")).toHaveCount(1);
  // Today's page: Live now cards, then the offline rows.
  await expect(page.getByRole("heading", { level: 2, name: "Live now" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Followed channels that are live" })).toContainText(
    "Alice",
  );
  const offline = page.getByRole("list", { name: "Followed channels that are offline" });
  await expect(offline.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByRole("list", { name: "Followed channels", exact: true })).toHaveCount(0);
  expect(asked.videos).toBe(0);
});

test("an unknown tab is the Overview", async ({ page }) => {
  await signedIn(page);
  await page.goto("/following.html?tab=nope");
  await expect(tabs(page).getByRole("link", { name: "Overview" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("heading", { level: 2, name: "Offline" })).toBeVisible();
});

test("each tab opens by its address, is marked, and shows its own content", async ({ page }) => {
  await signedIn(page);
  const links = tabs(page).getByRole("link");

  await page.goto("/following.html?tab=live");
  await expect(tabs(page).getByRole("link", { name: "Live" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("list", { name: "Followed channels that are live" })).toContainText(
    "Cleo",
  );
  await expect(page.getByRole("heading", { level: 2, name: "Offline" })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Followed channels that are offline" })).toHaveCount(
    0,
  );

  await page.goto("/following.html?tab=videos");
  await expect(links.filter({ hasText: "Videos" })).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("list", { name: "Recent videos from followed channels" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Live now" })).toHaveCount(0);

  await page.goto("/following.html?tab=channels");
  await expect(links.filter({ hasText: "Channels" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("list", { name: "Followed channels", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Offline" })).toHaveCount(0);
});

test("choosing a tab keeps it in the URL, and Back returns to the one before", async ({ page }) => {
  await signedIn(page);
  await page.goto("/following.html");
  await tabs(page).getByRole("link", { name: "Channels" }).click();
  await expect(page).toHaveURL("/following.html?tab=channels");
  await expect(tabs(page).getByRole("link", { name: "Channels" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await tabs(page).getByRole("link", { name: "Videos" }).click();
  await expect(page).toHaveURL("/following.html?tab=videos");
  // A reload stays on the tab.
  await page.reload();
  await expect(tabs(page).getByRole("link", { name: "Videos" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.goBack();
  await expect(page).toHaveURL("/following.html?tab=channels");
  await expect(page.getByRole("list", { name: "Followed channels", exact: true })).toBeVisible();
  await tabs(page).getByRole("link", { name: "Overview" }).click();
  await expect(page).toHaveURL("/following.html");
  await expect(page.getByRole("heading", { level: 2, name: "Live now" })).toBeVisible();
});

test("the Live tab lists only the live channels, and says so when none is live", async ({
  page,
}) => {
  await signedIn(page, [followed("Bob"), followed("Dan")]);
  await page.goto("/following.html?tab=live");
  await expect(page.getByText("None of the channels you follow is live.")).toBeVisible();
  await page.getByRole("link", { name: "Browse live channels" }).click();
  await expect(page).toHaveURL("/directory.html?tab=live");
});

test("Videos lists recordings and clips as the server sorts them, each linking to where it plays", async ({
  page,
}) => {
  const { asked } = await signedIn(page);
  await page.goto("/following.html?tab=videos");
  const cards = page
    .getByRole("list", { name: "Recent videos from followed channels" })
    .getByRole("listitem");
  await expect(cards).toHaveCount(3);
  await expect(cards.locator(".card-title")).toHaveText([
    "Rook endgames",
    "Clip by Viewer_9",
    /^Broadcast of /,
  ]);
  await expect(cards.nth(0).getByRole("link", { name: "Rook endgames" })).toHaveAttribute(
    "href",
    "/?broadcast=bob.hang&recording=20261207T080000Z",
  );
  await expect(cards.nth(1).getByRole("link", { name: "Clip by Viewer_9" })).toHaveAttribute(
    "href",
    "/clip.html?id=aaaaaaaaaaaa",
  );
  await expect(cards.nth(0).getByRole("link", { name: "Bob" })).toHaveAttribute(
    "href",
    "/channel.html?name=bob",
  );
  await expect(cards.nth(0)).toContainText("Chess");
  await expect(cards.nth(0)).toContainText("Recording");
  await expect(cards.nth(0)).toContainText("1:02:05 · 3 views");
  await expect(cards.nth(1)).toContainText("Clip");
  await expect(cards.nth(1)).toContainText("0:25 · 1 view");
  // The dev build mounts effects twice, so it may ask twice.
  expect(asked.videos).toBeGreaterThan(0);
});

test("Videos says so when the followed channels have none, and when it cannot load", async ({
  page,
}) => {
  await signedIn(page, follows(), []);
  await page.goto("/following.html?tab=videos");
  await expect(
    page.getByText("No recordings or clips from the channels you follow yet."),
  ).toBeVisible();

  await page.unroute("**/api/following/videos");
  await page.route("**/api/following/videos", (route) =>
    route.fulfill({ status: 500, json: { error: "something went wrong; try again" } }),
  );
  await page.reload();
  await expect(page.getByText("Cannot load this list right now.")).toBeVisible();
});

test("Channels is a tile for every followed channel, the live ones first, then by name", async ({
  page,
}) => {
  await signedIn(page);
  await page.goto("/following.html?tab=channels");
  const tiles = page
    .getByRole("list", { name: "Followed channels", exact: true })
    .getByRole("listitem");
  await expect(tiles.locator(".follow-tile-name")).toHaveText(["Alice", "Cleo", "Bob", "Dan"]);
  await expect(tiles.nth(0)).toContainText("LIVE");
  await expect(tiles.nth(0)).toContainText("3 viewers");
  await expect(tiles.nth(1)).toContainText("1 viewer");
  await expect(tiles.nth(2)).toContainText("Last live 3 days ago");
  await expect(tiles.nth(3)).toContainText("No past broadcast known");
  await expect(tiles.nth(2).getByRole("link", { name: /Bob/ })).toHaveAttribute(
    "href",
    "/channel.html?name=bob",
  );
  // Each has its Follow button, and unfollowing from here takes the tile away.
  await expect(tiles.getByRole("button", { name: /^Following / })).toHaveCount(4);
  await tiles.nth(3).getByRole("button", { name: "Following Dan" }).click();
  await page.getByRole("menuitem", { name: "Unfollow" }).click();
  await expect(tiles).toHaveCount(3);
});

test("with no follows every tab asks to follow a channel", async ({ page }) => {
  const { asked } = await signedIn(page, []);
  for (const tab of ["", "?tab=live", "?tab=videos", "?tab=channels"]) {
    await page.goto(`/following.html${tab}`);
    await expect(page.getByText("You do not follow any channels yet.")).toBeVisible();
  }
  expect(asked.videos).toBe(0);
});

test("signed out, every tab shows the sign-in prompt and asks for no videos", async ({ page }) => {
  await page.route("**/api/directory", (route) => route.fulfill({ json: { channels: [] } }));
  let asked = 0;
  await page.route("**/api/following/videos", (route) => {
    asked++;
    return route.fulfill({ status: 401, json: { error: "sign in first" } });
  });
  for (const tab of ["", "?tab=live", "?tab=videos", "?tab=channels"]) {
    await page.goto(`/following.html${tab}`);
    await expect(page.getByRole("link", { name: "Log in or sign up" })).toBeVisible();
    await expect(tabs(page).getByRole("link")).toHaveCount(4);
    await expect(page.getByRole("list", { name: /Followed channels|Recent videos/ })).toHaveCount(
      0,
    );
  }
  expect(asked).toBe(0);
});

test("the Videos and Channels tabs reach a phone with no sideways scroll", async ({ page }) => {
  await signedIn(page, [
    ...follows(),
    followed("Eve_the_channel_with_a_long_name", { last_live_at: "2026-12-01T10:00:00Z" }),
  ]);
  await page.setViewportSize({ width: 360, height: 740 });
  for (const tab of ["videos", "channels"]) {
    await page.goto(`/following.html?tab=${tab}`);
    await expect(page.getByRole("main").getByRole("listitem").first()).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, tab).toBeLessThanOrEqual(0);
  }
});
