// The dashboard's table of clips, as its streamer: the two tabs, the filters and deleting several
// at once. Everything else the desk asks for is unavailable here, which each part of it shows in
// its own place.
import { chatSocket, expect, test } from "./api.ts";
import { clip } from "./data.ts";

test("a streamer filters the channel's clips and deletes several", async ({ page }) => {
  let clips = [
    { ...clip, id: "aaaaaaaaaaaa", page: "/clips/aaaaaaaaaaaa", title: "First", by: "bruno" },
    { ...clip, id: "bbbbbbbbbbbb", page: "/clips/bbbbbbbbbbbb", title: "Second", by: "Alice" },
  ];
  const asked: string[] = [];
  const deleted: string[] = [];
  // Lists, not the object other chat requests get here: the log-only matches and moderators.
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    if (path === "/api/clips") {
      asked.push(url.search);
      const mine = url.searchParams.has("mine");
      return route.fulfill({
        json: { clips: mine ? clips.filter((c) => c.by === "Alice") : clips },
      });
    }
    if (request.method() === "DELETE" && path.startsWith("/api/clips/")) {
      const id = path.split("/").at(-1) as string;
      deleted.push(id);
      clips = clips.filter((c) => c.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith("/poster.jpg")) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk#clip-table");
  const panel = page.getByRole("region", { name: "Clips", exact: true });
  const rows = panel.getByRole("table").locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("bruno");

  await panel.getByRole("tab", { name: "Clips I made" }).click();
  await expect(rows).toHaveCount(1);
  await panel.getByRole("tab", { name: "Clips of my channel" }).click();
  await panel.getByLabel("Time range").selectOption("7d");
  await panel.getByLabel("Sort by").selectOption("views");
  await expect(rows).toHaveCount(2);
  await expect.poll(() => asked.at(-1)).toBe("?channel=alice.hang&window=7d&sort=views&limit=50");

  await panel.getByRole("checkbox", { name: "Select all clips" }).check();
  await panel.getByRole("button", { name: "Delete selected (2)" }).click();
  // Nothing is deleted until it is confirmed.
  const dialog = page.getByRole("dialog", { name: "Delete 2 clips?" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(deleted).toEqual([]);
  await panel.getByRole("button", { name: "Delete selected (2)" }).click();
  await dialog.getByRole("button", { name: "Delete clips" }).click();
  await expect(panel.getByText("2 clips deleted.")).toBeVisible();
  await expect(panel.getByText("No clips here.")).toBeVisible();
  expect(deleted).toEqual(["aaaaaaaaaaaa", "bbbbbbbbbbbb"]);
});
