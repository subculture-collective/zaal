// The producer desk as the one dashboard for running a channel (#754): its grouped sidebar, the
// channel settings that moved there from the account page, and the sidebar by keyboard and on a
// phone. The streamer is answered by the screenshot suite's fixtures, on top of this suite's.
import type { Page } from "@playwright/test";
import { signInAsStreamer } from "../e2e-visual/streamer.ts";
import { expect, test } from "./api.ts";

const nav = (page: Page) => page.getByRole("navigation", { name: "Desk sections" });
const groups = ["Stream", "Audience", "Content", "Moderation", "Settings", "Output"];

test("the desk groups every section, and an old channel settings link opens inside it", async ({
  page,
}) => {
  await signInAsStreamer(page);
  // The account page keeps the personal sections.
  await page.goto("/account#profile");
  await expect(
    page.getByRole("navigation", { name: "Account sections" }).getByRole("link"),
  ).toHaveText([
    "Profile",
    "Security",
    "Preferences",
    "Producer desk",
    "Channel settings",
    "Moderation",
  ]);

  // One address that moved; sections.test.ts and e2e/sections.spec.ts cover the other three.
  // Only one document load: WebKit reports the desk's requests as errors when a load cuts them.
  await page.goto("/account#deck");
  await expect(page).toHaveURL("/desk#deck");
  await expect(nav(page).getByRole("link", { name: "Link deck" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("region", { name: "Quick add" })).toBeVisible();
  await expect(nav(page).getByRole("heading")).toHaveText(groups);
  await expect(nav(page).getByRole("link", { name: "Moderation console" })).toHaveAttribute(
    "href",
    "/moderate",
  );
});

test("signed out, the desk asks for a channel owner and has no sidebar", async ({ page }) => {
  await page.goto("/desk");
  await expect(page.getByText(/Sign in as a channel owner/)).toBeVisible();
  await expect(nav(page)).toHaveCount(0);
});

for (const [size, viewport] of [
  ["desktop", { width: 1280, height: 800 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`on a ${size}, every section is reached by keyboard and opens with Enter`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await signInAsStreamer(page);
    await page.goto("/desk");
    const links = nav(page).getByRole("link");
    await expect(links.first()).toBeVisible();
    const names = await links.allTextContents();
    // On a phone the sidebar folds into one row under the header, with no group names.
    if (size === "phone") {
      const box = await nav(page).boundingBox();
      expect(box?.height).toBeLessThan(64);
      await expect(nav(page).getByRole("heading").first()).toBeHidden();
    }

    await links.first().focus();
    const reached: string[] = [];
    for (let step = 0; step < names.length * 2 && reached.length < names.length; step++) {
      const name = await page.evaluate(() => document.activeElement?.textContent ?? "");
      if (names.includes(name) && !reached.includes(name)) {
        reached.push(name);
        // A focused link is shown, even in the row that scrolls sideways.
        await expect(nav(page).getByRole("link", { name, exact: true })).toBeInViewport();
      }
      await page.keyboard.press("Tab");
    }
    expect(reached).toEqual(names);

    await nav(page).getByRole("link", { name: "Chat", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/desk#chat$/);
    await expect(page.getByRole("region", { name: "Emotes" })).toBeVisible();
  });
}

test("a title saved in Live controls is the one the channel form saves next", async ({ page }) => {
  await signInAsStreamer(page);
  // The channel's info, kept here so each save is what the next read returns.
  let stored = {
    title: "Old title",
    category: "Music",
    tags: ["chill"],
    language: "en",
    mature: false,
    avatar_url: "",
    about: "",
    links: [],
    panels: [],
    rules: "",
    rules_version: 0,
    followers: 0,
  };
  const puts: string[] = [];
  await page.route("**/api/channels/alice/info", async (route) => {
    if (route.request().method() === "PUT") {
      stored = { ...stored, ...route.request().postDataJSON() };
      puts.push(stored.title);
    }
    await route.fulfill({ json: stored });
  });

  await page.goto("/desk#live");
  const quick = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save changes" }) });
  await quick.getByLabel("Stream title").fill("New title");
  await quick.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Stream details saved.")).toBeVisible();

  await nav(page).getByRole("link", { name: "Channel", exact: true }).click();
  const full = page.getByRole("form", { name: "Stream and channel" });
  await expect(full.getByLabel("Stream title")).toHaveValue("New title");
  await full.getByRole("button", { name: /save/i }).click();
  await expect.poll(() => puts).toEqual(["New title", "New title"]);
});
