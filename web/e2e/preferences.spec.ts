// Viewer preferences (#264): set on the account page, kept in the browser, applied on the next
// page load. Browse and search answers are stubbed so no stream has to be live.
import { expect, type Page, test } from "@playwright/test";
import { openMore } from "./topbar.ts";

const stream = (name: string, mature: boolean) => ({
  name,
  broadcast: `${name}.hang`,
  viewers: 3,
  started_at: "2026-01-01T00:00:00Z",
  title: "",
  category: "",
  tags: [],
  language: "",
  mature,
});

async function stub(page: Page) {
  await page.route("**/api/directory", (route) =>
    route.fulfill({ json: { channels: [stream("plainone", false), stream("adultone", true)] } }),
  );
  await page.route("**/api/search?*", (route) =>
    route.fulfill({
      json: {
        query: "one",
        suggestions: [],
        channels: [
          { name: "plainone", broadcast: "plainone.hang", live: true, viewers: 3 },
          { name: "adultone", broadcast: "adultone.hang", live: true, viewers: 3 },
        ],
        live: [stream("plainone", false), stream("adultone", true)],
        categories: [],
        clips: [],
      },
    }),
  );
}

test("preferences are kept and applied on the next load", async ({ page }) => {
  const alertCalls: { method: string; show_name?: boolean }[] = [];
  await page.route("**/api/me/follow-alerts", async (route) => {
    const request = route.request();
    const body = request.postDataJSON() as { show_name?: boolean } | null;
    alertCalls.push({ method: request.method(), show_name: body?.show_name });
    await route.fulfill({ json: { show_name: body?.show_name ?? true } });
  });
  // The dev server's origin, which is also the watch page's: storage is per origin.
  await page.goto("/account.html");
  const panel = page.getByRole("region", { name: "Viewing preferences" });
  await panel.getByLabel("Colour theme").selectOption("violet");
  await panel.getByLabel("Starting quality").selectOption("720");
  await panel.getByLabel(/Show captions/).check();
  await panel.getByLabel(/theater mode/).check();
  await panel.getByLabel("Mature streams").selectOption("hide");
  await panel.getByLabel(/Show my name in stream alerts/).uncheck();
  await expect.poll(() => alertCalls).toContainEqual({ method: "PUT", show_name: false });

  // The theme applies at once, and the choice in the bar's More menu follows.
  await expect(page.locator("html")).toHaveAttribute("data-theme", "violet");
  const { menu } = await openMore(page);
  await expect(menu.getByRole("menuitemradio", { name: "Violet" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");

  // A reload shows the same choices.
  await page.reload();
  await expect(panel.getByLabel("Colour theme")).toHaveValue("violet");
  await expect(panel.getByLabel("Starting quality")).toHaveValue("720");
  await expect(panel.getByLabel(/Show captions/)).toBeChecked();
  await expect(panel.getByLabel(/theater mode/)).toBeChecked();
  await expect(panel.getByLabel("Mature streams")).toHaveValue("hide");

  // The watch page opens in theater mode.
  await page.goto("/?broadcast=test.hang");
  await expect(page.getByRole("button", { name: "Leave theater mode" })).toBeAttached();
  await expect(page.locator(".shell-bar")).toBeHidden();
});

test("a viewer can opt out before following", async ({ page }) => {
  const calls: string[] = [];
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { email: "viewer@example.com", name: "Viewer", role: "viewer" } }),
  );
  await page.route("**/api/follows", (route) => route.fulfill({ json: { channels: [] } }));
  await page.route("**/api/me/follow-alerts", async (route) => {
    const body = route.request().postDataJSON() as { show_name?: boolean } | null;
    calls.push(`${route.request().method()} ${body?.show_name ?? ""}`);
    await route.fulfill({ json: { show_name: body?.show_name ?? true } });
  });
  await page.route("**/api/channels/*/follow", async (route) => {
    calls.push(route.request().method());
    await route.fulfill({ status: 204 });
  });
  await page.route("**/api/directory", (route) =>
    route.fulfill({
      json: {
        channels: [
          {
            name: "Alice",
            broadcast: "alice.hang",
            viewers: 1,
            started_at: "2026-01-01T00:00:00Z",
            title: "",
            category: "",
            tags: [],
            language: "",
            mature: false,
          },
        ],
      },
    }),
  );
  await page.goto("/directory.html?tab=live");
  const card = page.getByRole("listitem").filter({ hasText: "Alice" });
  await card.getByRole("button", { name: "Alert privacy" }).click();
  await card.getByLabel("Show my name in stream alerts").uncheck();
  await card.getByRole("button", { name: "Follow Alice" }).click();
  await expect.poll(() => calls).toContain("PUT false");
  await expect.poll(() => calls).toContain("PUT");
  const preference = calls.indexOf("PUT false");
  const follow = calls.indexOf("PUT");
  expect(preference).toBeGreaterThanOrEqual(0);
  expect(follow).toBeGreaterThanOrEqual(0);
  expect(preference).toBeLessThan(follow);
});

test("hiding mature streams leaves them out of browse and search", async ({ page }) => {
  await stub(page);
  await page.goto("/directory.html?tab=live");
  const cards = page.getByRole("main").getByRole("listitem");
  await expect(cards.filter({ hasText: "adultone" })).toHaveCount(1);

  await page.evaluate(() => localStorage.setItem("zaal-mature", '"hide"'));
  await page.reload();
  await expect(cards.filter({ hasText: "plainone" })).toHaveCount(1);
  await expect(cards.filter({ hasText: "adultone" })).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("1 live now");

  await page.goto("/search.html?q=one&tab=live");
  await expect(page.getByRole("main").getByText("plainone").first()).toBeVisible();
  await expect(page.getByRole("main").getByText("adultone")).toHaveCount(0);

  await page.evaluate(() => localStorage.setItem("zaal-mature", '"ask"'));
  await page.reload();
  await expect(page.getByRole("main").getByText("adultone").first()).toBeVisible();
});

test("playing mature streams without asking skips the confirmation", async ({ page }) => {
  await page.route("**/api/channels/*/info", (route) =>
    route.fulfill({
      json: {
        title: "",
        category: "",
        tags: [],
        language: "",
        mature: true,
        avatar_url: "",
        about: "",
        links: [],
        panels: [],
      },
    }),
  );
  // List the channel as live, so the page shows the player and not the offline card (#409), which
  // would replace the frame as soon as the directory answered.
  await page.route("**/api/directory", (route) =>
    route.fulfill({ json: { channels: [{ name: "test", broadcast: "test.hang", viewers: 0 }] } }),
  );
  await page.goto("/?broadcast=test.hang");
  const gate = page.getByRole("region", { name: "Mature stream" });
  await expect(gate).toBeVisible();

  await page.evaluate(() => localStorage.setItem("zaal-mature", '"show"'));
  await page.reload();
  await expect(page.locator(".player-frame")).toBeVisible();
  await expect(gate).toBeHidden();
});
