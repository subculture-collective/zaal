// The dashboard's recordings, as their streamer: rename, hide and delete. Everything else the
// desk asks for is unavailable here, which each part of it shows in its own place.
import { chatSocket, expect, test } from "./api.ts";
import { recording } from "./data.ts";

test("a streamer renames, hides and deletes a recording", async ({ page }) => {
  let recordings = [{ ...recording, title: "Night one", views: 2, hidden: false }];
  const calls: [string, unknown][] = [];
  // Lists, not the object other chat requests get here: the log-only matches and moderators.
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    if (path === "/api/vods") return route.fulfill({ json: { recordings } });
    if (path === `/api/vods/alice.hang/${recording.id}`) {
      const body = request.postDataJSON();
      calls.push([request.method(), body]);
      recordings = request.method() === "DELETE" ? [] : [{ ...recordings[0], ...body }];
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith("/poster.jpg")) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk#recordings");
  const panel = page.getByRole("region", { name: "Recordings" });
  const row = panel.getByRole("listitem");
  await expect(row).toContainText("Night one");
  await expect(row).toContainText("2 views");

  await row.getByRole("button", { name: "Rename" }).click();
  await row.getByLabel("Title").fill("Opening night");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByText("Recording renamed.")).toBeVisible();
  await expect(row.getByRole("link", { name: "Opening night" })).toBeVisible();

  await row.getByRole("button", { name: "Hide" }).click();
  await expect(panel.getByText("Recording hidden.")).toBeVisible();
  await expect(row.getByText("Hidden", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Show" })).toBeVisible();

  // Nothing is deleted until it is confirmed.
  await row.getByRole("button", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete this recording?" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await row.getByRole("button", { name: "Delete" }).click();
  await dialog.getByRole("button", { name: "Delete recording" }).click();
  await expect(panel.getByText("Recording deleted.")).toBeVisible();
  await expect(panel.getByText("No finished broadcasts yet.")).toBeVisible();
  expect(calls).toEqual([
    ["PATCH", { title: "Opening night" }],
    ["PATCH", { hidden: true }],
    ["DELETE", null],
  ]);
});
