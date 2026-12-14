// The account page's tabs (#391): Profile, Security, Preferences and, for a streamer, Channel,
// each named by the address fragment. Viewers are answered by the test, so no account is made
// (sign-ups are rate limited); the streamer is real, to see the Channel tab's panels.
import { expect, type Page, test } from "@playwright/test";
import { unique } from "./accounts.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

const tabNames = ["Profile", "Security", "Preferences"];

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

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });

test("signed out, the page shows the sign-in forms and the preferences, with no tabs", async ({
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
  await expect(page.getByRole("tablist")).toHaveCount(0);
});

test("a viewer has three tabs, opens on Profile, and has no Channel tab", async ({ page }) => {
  await signedInViewer(page);
  await page.goto(control.accountUrl);
  const list = page.getByRole("tablist", { name: "Account" });
  await expect(list.getByRole("tab")).toHaveText(tabNames);
  await expect(tab(page, "Profile")).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, "Security")).toHaveAttribute("aria-selected", "false");
  // With no fragment the address stays as it was.
  await expect(page).toHaveURL(control.accountUrl);

  // The panels move as they are, each onto the tab a viewer would look for it on.
  const panel = page.getByRole("tabpanel", { name: "Profile" });
  await expect(panel.getByRole("form", { name: "Name" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Email address" })).toBeHidden();
  await expect(page.getByRole("region", { name: "Viewing preferences" })).toBeHidden();
  await expect(page.getByRole("tabpanel", { name: "Channel" })).toHaveCount(0);
});

test("each fragment opens its tab on load", async ({ page }) => {
  await signedInViewer(page);
  const security = page.getByRole("tabpanel", { name: "Security" });

  await page.goto(`${control.accountUrl}#security`);
  await expect(tab(page, "Security")).toHaveAttribute("aria-selected", "true");
  await expect(security.getByRole("form", { name: "Email address" })).toBeVisible();
  await expect(security.getByRole("form", { name: "Password" })).toBeVisible();
  await expect(security.getByRole("region", { name: "Two-factor sign-in" })).toBeVisible();
  await expect(security.getByRole("region", { name: "Active sessions" })).toBeVisible();
  await expect(security.getByRole("region", { name: "Passkeys" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Name" })).toBeHidden();

  await page.goto("about:blank");
  await page.goto(`${control.accountUrl}#preferences`);
  await expect(tab(page, "Preferences")).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("tabpanel", { name: "Preferences" }).getByRole("region", {
      name: "Viewing preferences",
    }),
  ).toBeVisible();
});

test("a fragment for a tab the viewer lacks, or no tab, opens the first tab", async ({ page }) => {
  await signedInViewer(page);
  for (const hash of ["#channel", "#nothing", "#"]) {
    await page.goto("about:blank");
    await page.goto(`${control.accountUrl}${hash}`);
    await expect(tab(page, "Profile")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("form", { name: "Name" })).toBeVisible();
  }
});

test("picking a tab puts it in the address, and the back button returns through the picks", async ({
  page,
}) => {
  await signedInViewer(page);
  await page.goto(control.accountUrl);
  await tab(page, "Security").click();
  await expect(page).toHaveURL(`${control.accountUrl}#security`);
  await expect(tab(page, "Security")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("form", { name: "Password" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Name" })).toBeHidden();

  await tab(page, "Preferences").click();
  await expect(page).toHaveURL(`${control.accountUrl}#preferences`);
  await expect(page.getByRole("region", { name: "Viewing preferences" })).toBeVisible();

  await page.goBack();
  await expect(tab(page, "Security")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("form", { name: "Password" })).toBeVisible();
  await page.goBack();
  await expect(tab(page, "Profile")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("form", { name: "Name" })).toBeVisible();
  await page.goForward();
  await expect(tab(page, "Security")).toHaveAttribute("aria-selected", "true");
});

test("the arrow keys move between tabs, and Home and End jump to the ends", async ({ page }) => {
  await signedInViewer(page);
  await page.goto(`${control.accountUrl}#profile`);
  await tab(page, "Profile").focus();
  // Only the selected tab is in the tab order.
  await expect(tab(page, "Profile")).toHaveAttribute("tabindex", "0");
  await expect(tab(page, "Security")).toHaveAttribute("tabindex", "-1");

  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Security")).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, "Security")).toBeFocused();
  await page.keyboard.press("End");
  await expect(tab(page, "Preferences")).toBeFocused();
  await expect(page).toHaveURL(`${control.accountUrl}#preferences`);
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Profile")).toBeFocused();
  await expect(tab(page, "Profile")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Preferences")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tab(page, "Profile")).toBeFocused();
});

test("each tab is a labelled panel, and a form left half filled survives a trip to another tab", async ({
  page,
}) => {
  await signedInViewer(page);
  await page.goto(control.accountUrl);
  const profile = tab(page, "Profile");
  const controls = await profile.getAttribute("aria-controls");
  await expect(page.locator(`#${controls}`)).toHaveAttribute("role", "tabpanel");
  await expect(page.locator(`#${controls}`)).toHaveAttribute(
    "aria-labelledby",
    "account-tab-profile",
  );

  await page.getByRole("form", { name: "Name" }).getByLabel("Name").fill("half_typed");
  await tab(page, "Security").click();
  await tab(page, "Profile").click();
  await expect(page.getByRole("form", { name: "Name" }).getByLabel("Name")).toHaveValue(
    "half_typed",
  );
});

test("Settings in the account menu opens the Profile tab", async ({ page }) => {
  await signedInViewer(page);
  await page.goto("/directory.html");
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/account\.html#profile$/);
  await expect(tab(page, "Profile")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("form", { name: "Name" })).toBeVisible();
});

test("a streamer has a Channel tab with the stream key, channel info and emotes", async ({
  page,
}) => {
  const name = `tabs_${unique()}`;
  await signUpStreamer(page, name);
  await expect(page.getByRole("tablist", { name: "Account" }).getByRole("tab")).toHaveText([
    ...tabNames,
    "Channel",
  ]);
  // signUpStreamer opened it by a click.
  await expect(page).toHaveURL(`${control.accountUrl}#channel`);
  const channel = page.getByRole("tabpanel", { name: "Channel" });
  await expect(channel.getByRole("region", { name: "Stream key" })).toBeVisible();
  await expect(channel.getByRole("region", { name: "Stream and channel" })).toBeVisible();
  await expect(channel.getByRole("region", { name: "Emotes" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Name" })).toBeHidden();

  // A fresh load of the fragment lands on it too.
  await page.goto("about:blank");
  await page.goto(`${control.accountUrl}#channel`);
  await expect(tab(page, "Channel")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Stream key" })).toBeVisible();
});
