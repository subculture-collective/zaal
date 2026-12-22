// The sidebar of the account page and the producer desk: each section is named by the address
// fragment. Viewers are answered by the test, so no account is made (sign-ups are rate limited);
// the streamer is real, to see the channel's panels. Also the footer's place on short pages.
import { expect, type Page, test } from "@playwright/test";
import { unique } from "./accounts.ts";
import { openSection, sectionLink, sectionNav } from "./sections.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

const viewerSections = ["Profile", "Security", "Preferences"];

async function signedInViewer(page: Page) {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { email: "alice@example.com", name: "Alice_1", role: "viewer" } }),
  );
  await page.route("**/api/passkeys", (route) => route.fulfill({ json: { passkeys: [] } }));
  await page.route("**/api/me/sessions", (route) => route.fulfill({ json: { sessions: [] } }));
  await page.route("**/api/me/two-factor", (route) =>
    route.fulfill({ json: { available: true, enabled: false, backup_codes_left: 0 } }),
  );
}

const panel = (page: Page, id: string) => page.locator(`[data-section="${id}"]`);
const expectOpen = (page: Page, name: string) =>
  expect(sectionLink(page, name)).toHaveAttribute("aria-current", "page");

test("signed out, the page shows the sign-in forms and the preferences, with no sidebar", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: { error: "signed out" } }),
  );
  await page.goto(control.accountUrl);
  await expect(page.getByRole("status")).toHaveText("signed out");
  await expect(page.getByRole("form", { name: "Sign up" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Viewing preferences" })).toBeVisible();
  await expect(sectionNav(page)).toHaveCount(0);
});

test("a viewer has three sections, opens on Profile, and has no channel sections", async ({
  page,
}) => {
  await signedInViewer(page);
  await page.goto(control.accountUrl);
  await expect(sectionNav(page).getByRole("link")).toHaveText(viewerSections);
  await expectOpen(page, "Profile");
  await expect(sectionLink(page, "Security")).not.toHaveAttribute("aria-current");
  // With no fragment the address stays as it was.
  await expect(page).toHaveURL(control.accountUrl);

  await expect(panel(page, "profile").getByRole("form", { name: "Name" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Email address" })).toBeHidden();
  await expect(page.getByRole("region", { name: "Viewing preferences" })).toBeHidden();
  await expect(panel(page, "channel")).toHaveCount(0);
});

test("each fragment opens its section on load", async ({ page }) => {
  await signedInViewer(page);
  const security = panel(page, "security");

  await page.goto(`${control.accountUrl}#security`);
  await expectOpen(page, "Security");
  await expect(security.getByRole("form", { name: "Email address" })).toBeVisible();
  await expect(security.getByRole("form", { name: "Password" })).toBeVisible();
  await expect(security.getByRole("region", { name: "Two-factor sign-in" })).toBeVisible();
  await expect(security.getByRole("region", { name: "Active sessions" })).toBeVisible();
  await expect(security.getByRole("region", { name: "Passkeys" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Name" })).toBeHidden();

  await page.goto("about:blank");
  await page.goto(`${control.accountUrl}#preferences`);
  await expectOpen(page, "Preferences");
  await expect(
    panel(page, "preferences").getByRole("region", { name: "Viewing preferences" }),
  ).toBeVisible();
});

test("a fragment for a section the viewer lacks, or for none, opens the first", async ({
  page,
}) => {
  await signedInViewer(page);
  for (const hash of ["#channel", "#nothing", "#"]) {
    await page.goto("about:blank");
    await page.goto(`${control.accountUrl}${hash}`);
    await expectOpen(page, "Profile");
    await expect(page.getByRole("form", { name: "Name" })).toBeVisible();
  }
});

test("picking a section puts it in the address, and the back button returns through the picks", async ({
  page,
}) => {
  await signedInViewer(page);
  await page.goto(control.accountUrl);
  await openSection(page, "Security");
  await expect(page).toHaveURL(`${control.accountUrl}#security`);
  await expectOpen(page, "Security");
  await expect(page.getByRole("form", { name: "Password" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Name" })).toBeHidden();

  await openSection(page, "Preferences");
  await expect(page).toHaveURL(`${control.accountUrl}#preferences`);
  await expect(page.getByRole("region", { name: "Viewing preferences" })).toBeVisible();

  await page.goBack();
  await expectOpen(page, "Security");
  await expect(page.getByRole("form", { name: "Password" })).toBeVisible();
  await page.goBack();
  await expectOpen(page, "Profile");
  await expect(page.getByRole("form", { name: "Name" })).toBeVisible();
  await page.goForward();
  await expectOpen(page, "Security");
});

test("the skip link keeps the open section, and a half-filled form survives a trip to another", async ({
  page,
}) => {
  await signedInViewer(page);
  await page.goto(control.accountUrl);
  const name = page.getByRole("form", { name: "Name" }).getByLabel("Name");
  await name.fill("half_typed");
  await openSection(page, "Security");
  await page.getByRole("link", { name: "Skip to content" }).press("Enter");
  await expect(page.locator("#main")).toBeFocused();
  await expectOpen(page, "Security");
  await openSection(page, "Profile");
  await expect(name).toHaveValue("half_typed");
});

test("Settings in the account menu opens the Profile section", async ({ page }) => {
  await signedInViewer(page);
  await page.goto("/browse");
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/account#profile$/);
  await expectOpen(page, "Profile");
  await expect(page.getByRole("form", { name: "Name" })).toBeVisible();
});

test("a streamer runs the channel from the desk, and the account page keeps the personal sections", async ({
  page,
}) => {
  const name = `tabs_${unique()}`;
  await signUpStreamer(page, name);
  const desk = `${control.webUrl}/desk`;
  // signUpStreamer followed Channel settings from the account page, then opened Channel.
  await expect(page).toHaveURL(`${desk}#channel`);
  await expect(sectionNav(page).getByRole("heading")).toHaveText([
    "Stream",
    "Audience",
    "Content",
    "Moderation",
    "Settings",
    "Output",
  ]);
  await expect(sectionNav(page).getByRole("link")).toHaveText([
    "Live controls",
    "Stage",
    "Followers",
    "Polls and giveaways",
    "Channel points",
    "Raids and screening",
    "Link deck",
    "Clip room",
    "Clips",
    "Moderation settings",
    "Review and appeals",
    "Moderation console",
    "Activity log",
    "Roles",
    "Channel",
    "Chat",
    "Overlays and goals",
    "Trends",
    "Past broadcasts",
    "Recordings",
    "Account settings",
  ]);
  // The moderation console keeps its own page.
  await expect(sectionLink(page, "Moderation console")).toHaveAttribute("href", "/moderate");
  await expect(panel(page, "moderation")).toHaveCount(0);
  await expect(panel(page, "channel").getByRole("region", { name: "Stream key" })).toBeVisible();
  await expect(
    panel(page, "channel").getByRole("region", { name: "Stream and channel" }),
  ).toBeVisible();
  await openSection(page, "Chat");
  await expect(panel(page, "chat").getByRole("region", { name: "Emotes" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Stream key" })).toBeHidden();
  await openSection(page, "Channel points");
  await expect(
    panel(page, "points").getByRole("button", { name: "Save point settings" }),
  ).toBeVisible();
  await openSection(page, "Link deck");
  await expect(panel(page, "deck").getByRole("region", { name: "Quick add" })).toBeVisible();

  // The account page has only the personal sections, and a way to the desk.
  await openSection(page, "Account settings");
  await expect(page).toHaveURL(control.accountUrl);
  await expect(sectionNav(page).getByRole("link")).toHaveText([
    ...viewerSections,
    "Producer desk",
    "Channel settings",
    "Moderation",
  ]);
  await expect(panel(page, "channel")).toHaveCount(0);

  // An old link to a channel section opens it on the desk, fragment and all.
  for (const [hash, label] of [
    ["#channel", "Channel"],
    ["#chat", "Chat"],
    ["#points", "Channel points"],
    ["#deck", "Link deck"],
  ]) {
    await page.goto("about:blank");
    await page.goto(`${control.accountUrl}${hash}`);
    await expect(page).toHaveURL(`${desk}${hash}`);
    await expectOpen(page, label);
  }
  // Back leaves the desk for the page before, not for the address that moved.
  await page.goBack();
  await expect(page).toHaveURL("about:blank");

  // What is typed and the query survive a change of section.
  await page.goto(control.accountUrl);
  await openSection(page, "Producer desk");
  await expect(page).toHaveURL(desk);
  await expectOpen(page, "Live controls");
  const title = panel(page, "live").getByLabel("Stream title");
  await title.fill("Half typed");
  await openSection(page, "Polls and giveaways");
  await expect(page.getByLabel("Poll question")).toBeVisible();
  await expect(title).toBeHidden();
  await page.goBack();
  await expect(title).toHaveValue("Half typed");
  await page.goto(`${desk}?list=none#shelves`);
  await expectOpen(page, "Link deck");
  await openSection(page, "Past broadcasts");
  await expect(page).toHaveURL(`${desk}?list=none#summary`);

  const folder = process.env.SCREENSHOTS;
  if (!folder) return;
  for (const [width, height, size] of [
    [1440, 900, "desktop"],
    [390, 844, "phone"],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const path of [
      "account#profile",
      "account#security",
      "desk#live",
      "desk#polls",
      "desk#points",
      "desk#raids",
      "desk#deck",
      "desk#clips",
      "desk#clip-table",
      "desk#channel",
      "desk#chat",
      "desk#overlays",
      "desk#summary",
      "desk#recordings",
      "browse",
      "search?q=x",
    ]) {
      await page.goto("about:blank");
      await page.goto(`${control.webUrl}/${path}`);
      await page.waitForTimeout(1_200);
      await page.screenshot({
        path: `${folder}/${size}-${path.replace(/[#?=]/g, "-")}.png`,
        fullPage: true,
      });
    }
  }
});

test("the footer sits at the bottom of the window on a short page, and the sidebar reaches it", async ({
  page,
}) => {
  await signedInViewer(page);
  await page.route("**/api/directory", (route) => route.fulfill({ json: { channels: [] } }));
  const bottom = async (selector: string) => {
    const box = await page.locator(selector).boundingBox();
    return Math.round((box?.y ?? 0) + (box?.height ?? 0));
  };
  for (const [width, height] of [
    [1440, 1200],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const path of ["/account", "/browse", "/playlists"]) {
      await page.goto(path);
      await expect(page.locator(".shell-footer")).toBeVisible();
      // On a phone the fixed page tabs take the last row.
      const end = width > 640 ? height : height - 48;
      await expect.poll(() => bottom(".shell-footer"), `${path} at ${width}`).toBe(end);
      expect(
        await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight),
        path,
      ).toBe(true);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.goto("/account");
  await expect(sectionNav(page)).toBeVisible();
  const footer = await page.locator(".shell-footer").boundingBox();
  expect(await bottom(".sections-nav")).toBe(Math.round(footer?.y ?? 0));
});
