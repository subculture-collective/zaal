// The producer desk's stream details and markers (#794, #761), as a signed-in streamer. Everything
// else the desk asks for is unavailable here, which each part of it shows in its own place.
import { chatSocket, expect, test } from "./api.ts";

test("the desk edits tags, language and the mature flag, and shows a refused save", async ({
  page,
}) => {
  let info = {
    title: "Old",
    category: "Music",
    tags: ["jazz"],
    language: "",
    mature: false,
    about: "Keep me",
  };
  let refuse = true;
  // Lists, not the object other chat requests get here: the log-only matches and moderators.
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/channels/alice/info") {
      if (route.request().method() !== "PUT") return route.fulfill({ json: info });
      if (refuse) return route.fulfill({ status: 400, json: { error: "too many tags" } });
      info = route.request().postDataJSON();
      return route.fulfill({ json: info });
    }
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk");
  const form = page.getByRole("form", { name: "Stream details" });
  await expect(form.getByText("3 of 140 characters")).toBeVisible();
  await form.getByLabel("Stream title").fill("Concert");
  await form.getByLabel("Tags").fill("jazz, #live");
  await form.getByLabel("Language").selectOption({ label: "English" });
  await form.getByLabel(/Mature/).check();
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "too many tags" })).toBeVisible();
  await expect(form.getByLabel("Tags")).toHaveValue("jazz, #live");

  refuse = false;
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Stream details saved.")).toBeVisible();
  await expect(form.getByLabel("Tags")).toHaveValue("jazz, live");
  expect(info).toEqual({
    title: "Concert",
    category: "Music",
    tags: ["jazz", "live"],
    language: "en",
    mature: true,
    about: "Keep me",
  });
});

test("the desk adds a marker and lists this stream's", async ({ page }) => {
  const markers = [{ at: "2026-01-10T18:05:00Z", description: "Intro" }];
  let sent: unknown;
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/channel/markers") {
      if (route.request().method() !== "POST") {
        return route.fulfill({ json: { live: true, markers } });
      }
      sent = route.request().postDataJSON();
      const added = { at: "2026-01-10T18:12:00Z", description: "Boss fight" };
      markers.push(added);
      return route.fulfill({ status: 201, json: added });
    }
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk");
  const panel = page.getByRole("region", { name: "Markers" });
  await panel.getByLabel("Description (optional)").fill("Boss fight");
  await panel.getByRole("button", { name: "Add marker" }).click();
  await expect(panel.getByText("Marker added.")).toBeVisible();
  await expect(panel.getByRole("listitem")).toHaveText([/Intro$/, /Boss fight$/]);
  expect(sent).toEqual({ channel: "alice", description: "Boss fight" });
});
