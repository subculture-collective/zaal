// The desk's follower list: counted, searched, ordered and paged, with hidden names only counted.
import { chatSocket, expect, test } from "./api.ts";

test("a streamer searches, orders and pages their followers", async ({ page }) => {
  const asked: string[] = [];
  await page.route("**/api/**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === "/api/me")
      return route.fulfill({ json: { name: "alice", role: "streamer", email: "a@example.com" } });
    if (pathname === "/api/channel/followers") {
      asked.push(searchParams.toString());
      const found = searchParams.get("q") === "zed";
      return route.fulfill({
        json: {
          total: 61,
          hidden: 1,
          matches: found ? 0 : 60,
          page_size: 50,
          followers: found ? [] : [{ name: "vera", followed_at: "2026-01-10T18:00:00Z" }],
        },
      });
    }
    // The page's other panels have nothing to show here.
    return route.fulfill({ status: 404, json: { error: "not here" } });
  });
  // Other sections of the desk read these as lists, not the object other chat requests get.
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.goto("/desk#followers");

  const panel = page.locator("section", { has: page.getByRole("heading", { name: "Followers" }) });
  await expect(panel).toContainText("61 followers. 1 of them keeps their name hidden.");
  await expect(panel.locator("tbody tr")).toHaveText([/^vera.*Jan 10, 2026$/]);
  await panel.getByRole("button", { name: "Next" }).click();
  await expect(panel.getByText("Page 2 of 2")).toBeVisible();
  await panel.getByLabel("Order").selectOption({ label: "Oldest first" });
  await expect(panel.getByText("Page 1 of 2")).toBeVisible();
  await panel.getByRole("searchbox", { name: "Name" }).fill("zed");
  await panel.getByRole("button", { name: "Search" }).click();
  await expect(panel.getByText("No follower by that name.")).toBeVisible();
  expect(asked).toEqual([
    "q=&sort=newest&page=1",
    "q=&sort=newest&page=2",
    "q=&sort=oldest&page=1",
    "q=zed&sort=oldest&page=1",
  ]);
});
