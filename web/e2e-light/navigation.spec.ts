// Entry, routing, history, Browse, the channel page and the search box.
import { expect, test } from "./api.ts";

test("Home lists the live channels, recordings and clips", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Zaal home");
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  const main = page.getByRole("main");
  for (const title of ["Building a synth", "Late night drawing", "Speedrun practice"]) {
    await expect(main.getByRole("link", { name: title, exact: true })).toBeVisible();
  }
  await expect(main.getByRole("heading", { name: "Recent recordings" })).toBeVisible();
  await expect(main.getByText("Synth building, part one")).toBeVisible();
  await expect(main.getByText("First oscillator")).toBeVisible();
});

test("an old page address moves to the new one", async ({ page }) => {
  await page.goto("/directory.html?tab=live&sort=recent");
  await expect(page).toHaveURL("/browse?tab=live&sort=recent");
  await expect(page.getByRole("combobox", { name: "Sort by" })).toHaveValue("recent");
});

test("Browse sorts and filters, and keeps both in the address", async ({ page }) => {
  await page.goto("/browse");
  const main = page.getByRole("main");
  await expect(main.getByRole("list", { name: "Categories" }).getByRole("link")).toHaveCount(3);
  await main.getByRole("link", { name: "Live channels", exact: true }).click();
  await expect(page).toHaveURL("/browse?tab=live");

  const titles = page
    .getByRole("list", { name: "Live channels", exact: true })
    .locator(".card-title");
  await expect(titles).toHaveText(["Building a synth", "Late night drawing", "Speedrun practice"]);
  await page.getByRole("combobox", { name: "Sort by" }).selectOption("recent");
  await expect(titles).toHaveText(["Speedrun practice", "Late night drawing", "Building a synth"]);
  await page.getByRole("combobox", { name: "Tag" }).selectOption("chill");
  await page.getByRole("combobox", { name: "Language" }).selectOption({ label: "French" });
  await expect(titles).toHaveText(["Late night drawing"]);
  // A chosen sort or filter says it is the live list, so ?tab=live goes.
  await expect(page).toHaveURL("/browse?sort=recent&lang=fr&tag=chill");

  await page.reload();
  await expect(titles).toHaveText(["Late night drawing"]);
  await expect(page.getByRole("combobox", { name: "Language" })).toHaveValue("fr");

  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(titles).toHaveCount(3);
  await expect(page).toHaveURL("/browse?sort=recent");
  await expect(page.getByRole("combobox", { name: "Language" })).toBeFocused();
});

test("a channel page shows who is live and keeps its tab in the address", async ({ page }) => {
  await page.goto("/@alice");
  await expect(page).toHaveTitle("alice · Zaal");
  await expect(page.getByRole("heading", { level: 1, name: "alice" })).toBeVisible();
  await expect(page.getByTestId("channel-live")).toContainText("LIVE");
  await expect(page.getByTestId("channel-followers")).toHaveText("3 followers");
  await expect(page.getByRole("link", { name: "Watch live" })).toHaveAttribute(
    "href",
    "/?broadcast=alice.hang",
  );

  const tabs = page.getByRole("navigation", { name: "Channel" });
  await tabs.getByRole("link", { name: "About" }).click();
  await expect(page).toHaveURL("/@alice?tab=about");
  await expect(page.getByText("alice is a made-up streamer.")).toBeVisible();
  await tabs.getByRole("link", { name: "Videos" }).click();
  await expect(page).toHaveURL("/@alice?tab=videos");
  await expect(page.getByRole("main").getByText("Synth building, part one")).toBeVisible();

  await page.reload();
  await expect(tabs.getByRole("link", { name: "Videos" })).toHaveAttribute("aria-current", "page");
});

test("Back and Forward restore each page without loading the document again", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    document.documentElement.dataset.sameDocument = "yes";
  });
  const heading = page.getByRole("heading", { level: 1 });
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Browse" })
    .click();
  await expect(heading).toHaveText("Browse");
  await page.getByRole("main").getByRole("link", { name: "Live channels", exact: true }).click();
  await page.getByRole("combobox", { name: "Tag" }).selectOption("speedrun");
  await page.getByRole("main").getByRole("link", { name: "bruno", exact: true }).click();
  await expect(heading).toHaveText("bruno");
  await expect(page).toHaveURL("/@bruno");

  await page.goBack();
  await expect(page).toHaveURL("/browse?tag=speedrun");
  await expect(page.getByRole("combobox", { name: "Tag" })).toHaveValue("speedrun");
  // A filter replaces the history entry, so the next step back is the tab before.
  await page.goBack();
  await expect(page).toHaveURL("/browse");
  await page.goBack();
  await expect(heading).toHaveText("Home");
  await page.goForward();
  await page.goForward();
  await page.goForward();
  await expect(heading).toHaveText("bruno");
  await expect(page.locator("html")).toHaveAttribute("data-same-document", "yes");
});

test("the search box suggests, opens a suggestion and searches the typed words", async ({
  page,
}) => {
  await page.goto("/");
  const box = page.getByRole("combobox", { name: "Search Zaal" });
  await box.fill("ali");
  const suggestion = page.getByRole("option", { name: /^alice/ });
  await expect(suggestion).toBeVisible();
  await box.press("Escape");
  await expect(suggestion).toBeHidden();
  // The first arrow opens the list again, on its first option.
  await box.press("ArrowDown");
  await expect(suggestion).toHaveAttribute("aria-selected", "true");
  await box.press("Enter");
  await expect(page).toHaveURL("/@alice");
  await expect(page.getByRole("heading", { level: 1, name: "alice" })).toBeVisible();

  await box.fill("cle");
  await box.press("Enter");
  await expect(page).toHaveURL("/search?q=cle");
  await expect(page.getByRole("main").getByRole("link", { name: /cleo/ }).first()).toBeVisible();

  // The box was emptied by the search, so it offers the recent ones.
  await box.click();
  await expect(page.getByRole("listbox", { name: "Recent searches" })).toContainText("cle");
});
