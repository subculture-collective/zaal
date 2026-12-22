// A channel page with a streamer's banner and accent colour.
import { expect, test } from "./api.ts";

test("shows the banner and shades the accent for the theme", async ({ page }) => {
  await page.route("**/api/channels/alice/info", (route) =>
    route.fulfill({
      json: {
        followers: 3,
        title: "",
        category: "",
        tags: [],
        language: "",
        mature: false,
        avatar_url: "",
        about: "",
        rules: "",
        rules_version: 0,
        // White would vanish on the light theme.
        accent: "#ffffff",
        banner_url: "/api/banners/alice/0123456789abcdef.jpg",
        links: [],
        panels: [],
      },
    }),
  );
  await page.route("**/api/banners/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="300"/>',
    }),
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/@alice");
  await expect(page.locator("img.channel-banner")).toBeVisible();
  const home = page
    .getByRole("navigation", { name: "Channel" })
    .getByRole("link", { name: "Home" });
  await expect(home).toHaveCSS("border-bottom-color", /rgb\((\d+), \1, \1\)/);
  await expect(home).not.toHaveCSS("border-bottom-color", "rgb(255, 255, 255)");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(home).toHaveCSS("border-bottom-color", "rgb(255, 255, 255)");
});

test("the home tab shows the featured playlist first and the suggested channels", async ({
  page,
}) => {
  await page.route("**/api/channels/alice/featured", (route) =>
    route.fulfill({
      json: {
        featured: { type: "playlist", id: "PL1", item: { id: "PL1", title: "Best of", items: 3 } },
        suggested: [{ name: "bob", broadcast: "bob.hang", avatar_url: "" }],
      },
    }),
  );
  await page.goto("/@alice");
  const featured = page.getByTestId("featured");
  await expect(featured.getByRole("link", { name: "Best of" })).toHaveAttribute(
    "href",
    "/playlists?id=PL1",
  );
  await expect(page.getByRole("region", { name: "Home" }).locator("h2").first()).toHaveText(
    "Featured",
  );
  await expect(page.getByTestId("suggested").getByRole("link", { name: "bob" })).toBeVisible();
});
