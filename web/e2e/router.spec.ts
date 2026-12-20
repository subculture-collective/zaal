import { expect, test, type WebSocket } from "@playwright/test";
import { expectPlaying } from "./player.ts";
import { chat } from "./stack.ts";

test("old app bookmarks land on clean paths and keep query parameters and fragments", async ({
  page,
}) => {
  for (const [old, clean] of [
    ["/directory.html?tab=live", "/browse?tab=live"],
    ["/channel.html?name=alice&tab=videos", "/@alice?tab=videos"],
    ["/clip.html?id=abcdefghijkl", "/clips/abcdefghijkl"],
    ["/account.html#profile", "/account#profile"],
    ["/playlist.html?id=123", "/playlists?id=123"],
    ["/desk.html#summary", "/desk#summary"],
  ] as const) {
    await page.goto(old);
    await expect(page).toHaveURL(clean);
    await expect(page.locator(".shell-bar")).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(clean);
    await expect(page.locator(".shell-bar")).toBeVisible();
  }
});

test("the first page's canonical address goes when the app moves on", async ({ page }) => {
  // As controld serves it; the dev server has no cards.
  await page.route("**/@alice", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      "</head>",
      '<link rel="canonical" href="https://zaal.example/@alice" /></head>',
    );
    await route.fulfill({ response, body });
  });
  await page.goto("/@alice");
  const canonical = page.locator('link[rel="canonical"]');
  await expect(page.locator(".shell-bar")).toBeVisible();
  await expect(canonical).toHaveCount(1);
  await page.getByRole("link", { name: "Videos", exact: true }).click();
  await expect(page).toHaveURL("/@alice?tab=videos");
  await expect(canonical).toHaveCount(1);
  await page.locator(".shell-nav").getByText("Browse").click();
  await expect(page).toHaveURL("/browse");
  await expect(canonical).toHaveCount(0);
});

test("navigation, search and Back keep the shell and move focus to the new page", async ({
  page,
}) => {
  await page.goto("/");
  const header = await page.locator(".shell-bar").elementHandle();
  const nav = page.locator(".shell-nav");
  await nav.getByText("Browse").click();
  await expect(page).toHaveURL("/browse");
  await expect(page.locator("#main")).toBeFocused();
  await nav.getByText("Following").click();
  await expect(page).toHaveURL("/following");
  const field = page.getByRole("combobox", { name: "Search Zaal" });
  await field.fill("cats");
  await field.press("Enter");
  await expect(page).toHaveURL("/search?q=cats");
  await page.goBack();
  await expect(page).toHaveURL("/following");
  await page.goForward();
  await expect(page).toHaveURL("/search?q=cats");
  expect(await header.evaluate((el) => el.isConnected)).toBe(true);
});

test("browsing retains moving video and the same chat socket until Close", async ({ page }) => {
  const sockets: WebSocket[] = [];
  page.on("websocket", (socket) => {
    if (socket.url() === chat.gatewayUrl) sockets.push(socket);
  });
  await page.goto("/?broadcast=test.hang");
  await expectPlaying(page, 1280, 720);
  await expect.poll(() => sockets.some((s) => !s.isClosed())).toBe(true);
  const socket = sockets.find((s) => !s.isClosed());
  const canvas = await page.locator("#player canvas").elementHandle();
  const nav = page.locator(".shell-nav");
  // Older API responses and chat history can still link to the previous document.
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/directory.html";
    document.body.append(link);
    link.click();
    link.remove();
  });
  await expect(page).toHaveURL("/browse");
  const mini = page.locator(".watch[data-minimized]");
  await expect(mini).toBeInViewport({ ratio: 1 });
  await expectPlaying(page, 1280, 720);
  await nav.getByText("Following").click();
  await expect(page).toHaveURL("/following");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(mini).toBeInViewport({ ratio: 1 });
  const rect = await mini.boundingBox();
  const tabs = await page.locator(".phone-tabs").boundingBox();
  expect(rect && tabs && rect.y + rect.height <= tabs.y).toBe(true);
  await mini.getByText("Return to player").click();
  await expect(page).toHaveURL("/watch/test");
  await expect(mini).toHaveCount(0);
  expect(await canvas.evaluate((el) => el.isConnected)).toBe(true);
  expect(socket?.isClosed()).toBe(false);
  await page.goBack();
  await mini.getByRole("button", { name: "Close player" }).click();
  await expect(page.locator("#player")).toHaveCount(0);
  await expect.poll(() => socket?.isClosed()).toBe(true);
  await expect(page).toHaveURL("/following");
});

test("a watch address opens directly, survives refresh and replaces the old query form", async ({
  page,
}) => {
  await page.goto("/watch/test");
  await expectPlaying(page, 1280, 720);
  await expect(page).toHaveTitle(/test/);
  await page.reload();
  await expect(page).toHaveURL("/watch/test");
  await expectPlaying(page, 1280, 720);

  // An old bookmark lands on the channel's path with its other parameters and fragment.
  await page.goto("/?broadcast=test.hang&utm_source=bookmark#chat");
  await expect(page).toHaveURL("/watch/test?utm_source=bookmark#chat");
  await expectPlaying(page, 1280, 720);

  await page.goto("/watch/Test");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.locator("#player")).toHaveCount(0);
});

test("Back, Forward and old links keep the same player and chat", async ({ page }) => {
  const sockets: WebSocket[] = [];
  page.on("websocket", (socket) => {
    if (socket.url() === chat.gatewayUrl) sockets.push(socket);
  });
  await page.goto("/watch/test");
  await expectPlaying(page, 1280, 720);
  await expect.poll(() => sockets.some((s) => !s.isClosed())).toBe(true);
  const socket = sockets.find((s) => !s.isClosed());
  const canvas = await page.locator("#player canvas").elementHandle();
  const mini = page.locator(".watch[data-minimized]");

  // A link in the old form to the stream on screen changes nothing.
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/?broadcast=test.hang";
    document.body.append(link);
    link.click();
    link.remove();
  });
  await expect(page).toHaveURL("/watch/test");

  await page.locator(".shell-nav").getByText("Browse").click();
  await expect(mini).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/watch/test");
  await expect(mini).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL("/browse");
  await expect(mini).toBeVisible();
  await page.goBack();
  await expectPlaying(page, 1280, 720);
  expect(await canvas?.evaluate((el) => el.isConnected)).toBe(true);
  expect(socket?.isClosed()).toBe(false);
});
