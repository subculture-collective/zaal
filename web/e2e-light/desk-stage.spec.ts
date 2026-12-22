// The desk's way to Stage. The sidebar is the streamer's: a helper's desk has none.
import { chatSocket, expect, test } from "./api.ts";

test("a streamer opens their Stage from the desk, and a helper is not offered it", async ({
  page,
}) => {
  // The moderator list is a list, like the log-only matches, not the object other chat requests get.
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk?channel=bruno");
  await expect(page.getByRole("heading", { name: "Producer desk for bruno" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Stage", exact: true })).toHaveCount(0);

  await page.goto("/desk");
  const desk = page.getByRole("navigation", { name: "Desk sections" });
  await desk.getByRole("link", { name: "Stage", exact: true }).click();
  await expect(page).toHaveURL(/\/stage\.html$/);
  await expect(page.getByRole("button", { name: "Join my stage" })).toBeVisible();
});
