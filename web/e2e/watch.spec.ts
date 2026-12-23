import { expect, type Page, test } from "@playwright/test";
import { signedInFollows } from "./follows.ts";
import { expectPlaying } from "./player.ts";

test("the watch page marks an unlisted broadcast live during playback", async ({ page }) => {
  await page.route("**/api/directory", (route) => route.fulfill({ json: { channels: [] } }));
  await page.route("**/api/channels/test/info", (route) => route.fulfill({ status: 404 }));
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  await expect(page.locator(".channel-what")).toHaveText("Live on Zaal");
  await expect(page.locator(".channel-badge .live-tag")).toBeVisible();
});

test("the picture plays when chat has no room for the viewer", async ({ page }) => {
  await page.routeWebSocket("**/connection/websocket", (socket) => socket.close({ code: 1011 }));
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  await expect(page.locator(".chat-status")).toHaveText(
    "Chat is not available right now. Trying again.",
  );
});

test("the watch page has a Follow button that follows at once", async ({ page }) => {
  const follows = await signedInFollows(page, []);
  await page.goto("/?broadcast=test.hang");
  const follow = page.getByRole("button", { name: /^Follow \S+/ });
  await expect(follow).toBeVisible();
  await follow.click();
  await expect(page.getByRole("button", { name: /^Following \S+/ })).toBeVisible();
  await expect.poll(() => follows.calls.length).toBe(1);
  expect(follows.calls[0]).toMatch(/^PUT /);
});

test("a phone keeps the picture above switchable watch sections", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?broadcast=test.hang");
  const watch = page.locator(".watch");
  await expect(watch).toHaveAttribute("data-phone-tab", "chat");
  await expect(page.getByRole("button", { name: "Chat", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Videos" }).click();
  await expect(watch).toHaveAttribute("data-phone-tab", "videos");
  await expect(page.getByRole("button", { name: "Videos" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".watch-phone-tabs")).toBeVisible();
  await expect(page.getByRole("link", { name: "All videos" })).toBeVisible();
  await page.getByRole("button", { name: "About", exact: true }).click();
  await expect(page.getByText("Channel home and schedule")).toBeVisible();
  await page.getByRole("button", { name: "Rewards", exact: true }).click();
  await expect(page.locator(".watch-panel-rewards")).toBeVisible();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  for (const width of [320, 375, 390, 406, 430]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const composer = await page.locator(".chat-send").boundingBox();
    expect(composer && composer.y + composer.height).toBeLessThanOrEqual(796);
  }
  await page.setViewportSize({ width: 844, height: 390 });
  const chat = page.locator(".watch-chat-slot");
  await expect(chat).toBeHidden();
  await page.getByRole("button", { name: "Expand chat" }).click();
  await expect(chat).toHaveCSS("position", "absolute");
  await page.getByRole("button", { name: "Collapse chat" }).click();
  await expect(chat).toBeHidden();
  await page.getByRole("button", { name: "Expand chat" }).click();
  await expect(chat).toBeVisible();
});

// The offline card (#409). `test.hang` plays on the test relay, so the tests make it a channel
// that exists and answer the directory and its recordings themselves, to say when it is live.
const emptyInfo = {
  title: "",
  category: "",
  tags: [],
  language: "",
  mature: false,
  avatar_url: "",
  about: "",
  rules: "",
  rules_version: 0,
  links: [],
  panels: [],
};
const hour = 3_600_000;
const day = 24 * hour;
const live = [{ name: "test", broadcast: "test.hang", viewers: 0 }];

interface Stub {
  recordings: object[];
  /** What the directory answers; set to `live` to make the channel go live. */
  channels: object[];
  /** How many answers left the channel out. */
  empty: number;
  /** Set to make the second such answer wait for it. */
  hold?: Promise<void>;
}

async function stubChannel(page: Page, recordings: object[], channels: object[]): Promise<Stub> {
  const stub: Stub = { recordings, channels, empty: 0 };
  await page.route("**/api/directory", async (route) => {
    if (stub.channels.length === 0 && ++stub.empty === 2) await stub.hold;
    await route.fulfill({ json: { channels: stub.channels } });
  });
  await page.route("**/api/channels/test/info", (route) => route.fulfill({ json: emptyInfo }));
  await page.route("**/api/vods?*", (route) => {
    const live = new URL(route.request().url()).searchParams.has("live");
    return route.fulfill({ json: { recordings: live ? [] : stub.recordings } });
  });
  return stub;
}

function recording(id: string, endedAgo: number, extra: object = {}) {
  return {
    id,
    started_at: new Date(Date.now() - endedAgo - hour).toISOString(),
    duration_ms: hour,
    playlist: `/vod/${id}/index.m3u8`,
    ...extra,
  };
}

test("a channel that is not live makes its latest broadcast the next action", async ({ page }) => {
  await stubChannel(
    page,
    [
      recording("older", 9 * day, { title: "Old one" }),
      recording("last", 3 * day, { title: "Speedrun night" }),
    ],
    [],
  );
  const follows = await signedInFollows(page, []);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?broadcast=test.hang");
  const card = page.getByRole("region", { name: "Offline" });
  await expect(card).toBeVisible();
  await expect(card.getByText("Offline", { exact: true })).toBeVisible();
  await expect(card.getByText("test", { exact: true })).toBeVisible();
  // The newest recording, with its age, and the page that plays it.
  const last = card.getByRole("link");
  await expect(last).toContainText("Watch latest broadcast");
  await expect(last).toContainText("Last broadcast: Speedrun night, 3 days ago");
  await expect(last).toContainText("1:00:00");
  await expect(last).toHaveAttribute("href", "/watch/test?recording=last");
  // No player behind it, and the frame is the player's 16:9.
  await expect(page.locator("#player")).toHaveCount(0);
  const box = await card.boundingBox();
  expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(16 / 9, 1);

  // The channel row owns the one follow control, outside the player frame.
  await expect(card.getByRole("button", { name: /Follow test/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Follow test" }).click();
  await expect(page.getByRole("button", { name: "Following test" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Notifications for test/ })).toBeVisible();
  expect(follows.calls).toEqual(["PUT test"]);
});

test("a channel with no recordings explains that it has nothing to watch yet", async ({ page }) => {
  await stubChannel(page, [], []);
  await page.goto("/?broadcast=test.hang");
  const card = page.getByRole("region", { name: "Offline" });
  await expect(card.getByText("Offline", { exact: true })).toBeVisible();
  await expect(card.getByText("This channel has no past broadcasts yet.")).toBeVisible();
  await expect(card.getByRole("button", { name: /Follow test/ })).toHaveCount(0);
  await expect(card.getByRole("link")).toHaveCount(0);
  await expect(card.getByText(/Last broadcast/)).toHaveCount(0);
});

test("when the channel goes live the card gives way to the player, with no reload", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const stub = await stubChannel(page, [recording("last", day)], []);
  await page.goto("/?broadcast=test.hang");
  const card = page.getByRole("region", { name: "Offline" });
  await expect(card).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { kept: boolean }).kept = true;
  });

  stub.channels = live;
  // The page asks the directory every 10 s.
  await expect(card).toBeHidden({ timeout: 25_000 });
  await expectPlaying(page, 1280, 720);
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});

test("a live channel that leaves the directory gets the card on the second answer, not the first", async ({
  page,
}) => {
  test.setTimeout(90_000);
  let release = () => {};
  const stub = await stubChannel(page, [recording("last", hour)], live);
  stub.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  const card = page.getByRole("region", { name: "Offline" });
  await expect(card).toHaveCount(0);

  stub.channels = [];
  // The page has seen the first answer that left the channel out when it asks for the second,
  // and that one waits.
  await expect.poll(() => stub.empty, { timeout: 30_000 }).toBe(2);
  await expect(card).toHaveCount(0);
  await expect(page.locator("#player")).toHaveCount(1);
  release();
  await expect(card).toBeVisible();
  await expect(card.getByRole("link")).toContainText("Last broadcast");
  await expect(page.locator("#player")).toHaveCount(0);
});

test("watch credit starts with a moving live picture", async ({ page }) => {
  await signedInFollows(page, []);
  await stubChannel(page, [], live);
  const samples: string[] = [];
  await page.route("**/api/points/watch/**", async (route) => {
    samples.push(new URL(route.request().url()).search);
    await route.fulfill({ status: 204 });
  });
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  await expect.poll(() => samples).toEqual(["?played_ms=0"]);
});
