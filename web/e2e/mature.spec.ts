// The confirmation before a mature stream plays (#263): a channel that is not mature shows the
// player at once; once the streamer marks it mature the watch page asks first, plays nothing
// until the viewer confirms, and does not ask again in the same browser session.
import { expect, type Page, test } from "@playwright/test";
import { unique } from "./accounts.ts";
import { sectionLink, sectionNav } from "./sections.ts";
import { control, ports } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

/** Makes a streamer who marked the channel mature; leaves the page on their account page. */
async function matureStreamer(page: Page): Promise<string> {
  const name = `mature_${unique()}`;
  await signUpStreamer(page, name);
  const form = page
    .getByRole("region", { name: "Stream and channel" })
    .getByRole("form", { name: "Stream and channel" });
  await form.getByLabel(/Mature/).check();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved")).toBeVisible();
  return name.toLowerCase();
}

/**
 * The requests that mean media is on its way: the relay (any protocol), an LL-HLS playlist or
 * segment, and the token that lets the player in. The page's own code for HLS is not one.
 */
function mediaRequests(page: Page): string[] {
  const seen: string[] = [];
  const media = (url: string) =>
    url.includes(`:${ports.relay}`) ||
    /\/hls\/|\.m3u8|\.m4s/.test(url) ||
    url.includes("/api/session");
  page.on("request", (request) => {
    if (media(request.url())) seen.push(request.url());
  });
  page.on("websocket", (socket) => {
    if (media(socket.url())) seen.push(socket.url());
  });
  return seen;
}

// The channel here is never live, so what the page shows past the question is the player's frame
// until the directory answers and then the offline card (#409): either is "not asking".
const shown = ".player-frame, .offline-card";

test("a mature stream asks before it plays", async ({ page }) => {
  const name = `mature_${unique()}`;
  const channel = name.toLowerCase();
  await signUpStreamer(page, name);

  // Not marked mature: the player is there at once.
  await page.goto(`/?broadcast=${channel}.hang`);
  await expect(page.locator(shown)).toBeVisible();
  await expect(page.getByRole("region", { name: "Mature stream" })).toBeHidden();

  // The streamer marks it mature.
  await page.goto(`${control.accountUrl}#channel`);
  const form = page
    .getByRole("region", { name: "Stream and channel" })
    .getByRole("form", { name: "Stream and channel" });
  await form.getByLabel(/Mature/).check();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved")).toBeVisible();

  // Now the page asks, and there is no picture to play.
  await page.goto(`/?broadcast=${channel}.hang`);
  const gate = page.getByRole("region", { name: "Mature stream" });
  await expect(
    gate.getByRole("heading", { name: `${channel} marked this stream as for adults` }),
  ).toBeVisible();
  await expect(gate.getByRole("link", { name: "Go home" })).toBeVisible();
  await expect(gate.getByRole("link", { name: "Change mature content settings" })).toBeVisible();
  await expect(page.locator(shown)).toHaveCount(0);
  await expect(page.locator("video")).toHaveCount(0);

  await gate.getByRole("button", { name: "Start watching" }).click();
  await expect(gate).toBeHidden();
  await expect(page.locator(shown)).toBeVisible();

  // The choice lasts for the session, across a reload.
  await page.reload();
  await expect(page.locator(shown)).toBeVisible();
  await expect(gate).toBeHidden();

  // A new session asks again.
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(gate).toBeVisible();
});

test("the warning's choices come in a fixed order, starting with Start watching", async ({
  page,
}) => {
  const channel = await matureStreamer(page);
  await page.goto(`/?broadcast=${channel}.hang`);
  const gate = page.getByRole("region", { name: "Mature stream" });
  const start = gate.getByRole("button", { name: "Start watching" });
  await expect(start).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(gate.getByRole("link", { name: "Go home" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(gate.getByRole("link", { name: "Change mature content settings" })).toBeFocused();
});

test("Go home leaves without playing anything", async ({ page }) => {
  const channel = await matureStreamer(page);
  const media = mediaRequests(page);

  await page.goto(`/?broadcast=${channel}.hang`);
  const gate = page.getByRole("region", { name: "Mature stream" });
  await expect(gate).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);
  expect(media).toEqual([]);

  // A link to the home page, not a step back: a viewer who came from outside stays on the site.
  await expect(gate.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
  await gate.getByRole("link", { name: "Go home" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/" && url.search === "");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);
  expect(media).toEqual([]);
});

test("the settings link opens Preferences, signed out and signed in", async ({ page }) => {
  const channel = await matureStreamer(page);
  const setting = page
    .getByRole("region", { name: "Viewing preferences" })
    .getByLabel("Mature streams");

  // Signed in, on the origin the session belongs to.
  await page.goto(`${control.webUrl}/?broadcast=${channel}.hang`);
  const gate = page.getByRole("region", { name: "Mature stream" });
  await gate.getByRole("link", { name: "Change mature content settings" }).click();
  await expect(sectionLink(page, "Preferences")).toHaveAttribute("aria-current", "page");
  await expect(setting).toBeVisible();
  await expect(setting).toHaveValue("ask");

  // Signed out, where the account page shows the preferences without a sidebar.
  await page.context().clearCookies();
  await page.goto(`/?broadcast=${channel}.hang`);
  await gate.getByRole("link", { name: "Change mature content settings" }).click();
  await expect(page).toHaveURL(/\/account#preferences$/);
  await expect(sectionNav(page)).toHaveCount(0);
  await expect(setting).toBeVisible();

  // Choosing to play without asking, then going back, plays without the warning.
  await setting.selectOption("show");
  await page.goto(`/?broadcast=${channel}.hang`);
  await expect(page.locator(shown)).toBeVisible();
  await expect(gate).toBeHidden();
});
