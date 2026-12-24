// The dashboard's recordings, as their streamer: download, rename, hide and delete. Everything else the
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

test("a streamer downloads a recording as a file, and is told when they cannot", async ({
  page,
}) => {
  let refuse = false;
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    if (path === "/api/vods")
      return route.fulfill({ json: { recordings: [{ ...recording, title: "Night one" }] } });
    if (path === `/api/vods/alice.hang/${recording.id}/download.mp4`) {
      if (refuse) return route.fulfill({ status: 503, json: { error: "too many downloads now" } });
      const ranged = request.headers().range !== undefined;
      return route.fulfill({
        status: ranged ? 206 : 200,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Disposition": "attachment",
          ...(ranged && { "Content-Range": "bytes 0-0/1420000000" }),
        },
        body: "x",
      });
    }
    if (path.endsWith("/poster.jpg")) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk#recordings");
  const panel = page.getByRole("region", { name: "Recordings" });
  const link = panel.getByRole("link", { name: "Download" });
  await expect(link).toHaveAttribute("download", /^Night one 20\d\d-\d\d-\d\d\.mp4$/);
  await link.click();
  await expect(panel.getByText("Downloading Night one, 1.4 GB.")).toBeVisible();
  refuse = true;
  await link.click();
  await expect(
    panel.getByRole("alert").filter({ hasText: "too many downloads now" }),
  ).toBeVisible();
});

test("a streamer saves a highlight from a recording, and it shows on the videos tab", async ({
  page,
}) => {
  let highlights: Record<string, unknown>[] = [];
  const saved: unknown[] = [];
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { name: "Alice", role: "streamer" } }),
  );
  await page.route("**/api/channels/alice/points", (route) =>
    route.fulfill({ status: 404, json: { error: "not set up" } }),
  );
  await page.route("**/api/highlights**", (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fulfill({ json: { highlights } });
    const body = request.postDataJSON();
    saved.push(body);
    highlights = [{ ...body, id: "h1", created_at: "2026-01-11T10:00:00Z" }];
    return route.fulfill({ status: 201, json: highlights[0] });
  });
  await page.goto(`/watch/alice/recordings/${recording.id}`);
  const panel = page.locator(".save-highlight");
  await panel.getByText("Save a highlight", { exact: true }).click();
  const form = panel.getByRole("form", { name: "Save a highlight" });
  await form.getByLabel("Title").fill("The first note");
  await form.getByLabel("Start", { exact: true }).fill("0:02");
  await form.getByLabel("End", { exact: true }).fill("0:02");
  await form.getByRole("button", { name: "Save highlight" }).click();
  await expect(panel.getByRole("alert")).toHaveText("The end must be after the start.");
  await form.getByLabel("End", { exact: true }).fill("0:09");
  await form.getByRole("button", { name: "Save highlight" }).click();
  await expect(panel.getByRole("status")).toHaveText("Highlight saved to your videos.");
  expect(saved).toEqual([
    {
      broadcast: "alice.hang",
      recording: recording.id,
      title: "The first note",
      start_ms: 2000,
      end_ms: 9000,
    },
  ]);

  // The videos tab has them under their own filter, each playing its range.
  await page.locator(".channel-bar").getByRole("link", { name: "alice", exact: true }).click();
  await page.getByRole("link", { name: "Videos", exact: true }).click();
  await page.getByRole("link", { name: "Highlights", exact: true }).click();
  await expect(page).toHaveURL(/filter=highlights/);
  await expect(page.getByRole("link", { name: /The first note/ })).toHaveAttribute(
    "href",
    `/watch/alice/recordings/${recording.id}?t=2&end=9`,
  );
});

test("a streamer chooses how long recordings are kept, and sees when each goes", async ({
  page,
}) => {
  let days = 30;
  let warn = true;
  const saved: unknown[] = [];
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    if (path === "/api/vods") return route.fulfill({ json: { recordings: [recording] } });
    if (path === "/api/channel/recording-retention") {
      if (request.method() === "PUT") {
        saved.push(request.postDataJSON());
        ({ days, warn } = request.postDataJSON());
      }
      const at = days === 7 ? "2099-01-07T12:00:00Z" : "2099-01-30T12:00:00Z";
      const recordings = { [recording.id]: { at } };
      const { id, title, started_at } = recording;
      const soon = days === 7 ? [{ id, title, started_at, at }] : [];
      return route.fulfill({ json: { days, platform_days: 30, warn, recordings, soon } });
    }
    if (path.endsWith("/poster.jpg")) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk#recordings");
  const panel = page.getByRole("region", { name: "Recordings" });
  const limit = panel.getByLabel("Keep past broadcasts");
  await expect(limit).toHaveValue("30");
  await expect(panel.getByText(/every recording after 30 days/)).toBeVisible();
  const row = panel.getByRole("list", { name: "Your recordings" }).getByRole("listitem");
  await expect(row).toContainText(/Removed after .*30/);

  const soon = panel.getByRole("region", { name: "Deleted within a week" });
  await expect(soon).toBeHidden();

  const email = panel.getByLabel("Email me before recordings are deleted");
  await expect(email).toBeChecked();
  await limit.selectOption({ label: "7 days" });
  await email.uncheck();
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(limit).toHaveValue("7");
  await expect(email).not.toBeChecked();
  await expect(row).toContainText(/Removed after .*\b0?7\b/);
  expect(saved).toEqual([{ days: 7, warn: false }]);
  // What goes within a week is said first, to download while it is there.
  await expect(soon.getByRole("listitem")).toContainText(/Removed after .*\b0?7\b/);
  await expect(soon.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    `/api/vods/alice.hang/${recording.id}/download.mp4`,
  );
});

test("a streamer links YouTube, sends a recording there and sees it arrive", async ({ page }) => {
  await page.clock.install();
  const channel = { id: "UCalice", title: "Alice on YouTube" };
  let youTube: Record<string, unknown> = {
    available: true,
    channel: null,
    auto: false,
    privacy: "private",
    uploads: {},
  };
  const upload = (state: string, more = {}) => {
    youTube = { ...youTube, uploads: { [recording.id]: { state, percent: 0, ...more } } };
  };
  const calls: [string, string, unknown][] = [];
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("https://accounts.google.test/**", (route) => {
    youTube = { ...youTube, channel };
    return route.fulfill({
      status: 200,
      contentType: "text/html",
      body: `<a href="${new URL("/desk?youtube=linked#recordings", page.url())}">Allow</a>`,
    });
  });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    if (path === "/api/vods")
      return route.fulfill({ json: { recordings: [{ ...recording, title: "Night one" }] } });
    if (path.includes("youtube") && request.method() !== "GET") {
      calls.push([request.method(), path, request.postDataJSON()]);
      if (path === "/api/channel/youtube/link")
        return route.fulfill({ json: { url: "https://accounts.google.test/consent" } });
      if (path === "/api/channel/youtube")
        youTube =
          request.method() === "DELETE"
            ? { ...youTube, channel: null, auto: false }
            : { ...youTube, ...request.postDataJSON() };
      else {
        upload("waiting");
        return route.fulfill({ status: 202 });
      }
    }
    if (path === "/api/channel/youtube") return route.fulfill({ json: youTube });
    if (path.endsWith("/poster.jpg")) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk?youtube=refused#recordings");
  const panel = page.getByRole("region", { name: "Recordings", exact: true });
  const settings = panel.getByRole("region", { name: "Recordings on YouTube" });
  const row = panel.getByRole("list", { name: "Your recordings" }).getByRole("listitem");
  const alert = panel.getByRole("alert").filter({ hasText: "you did not allow it" });
  await expect(alert).toBeVisible();
  await expect(page).toHaveURL(/\/desk#recordings$/);
  await expect(row.getByRole("link", { name: "Night one" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Send to YouTube" })).toBeHidden();

  await settings.getByRole("button", { name: "Link a YouTube channel" }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(panel.getByText("Your YouTube channel is linked.")).toBeVisible();
  await expect(page).toHaveURL(/\/desk#recordings$/);
  await expect(settings.getByRole("link", { name: channel.title })).toHaveAttribute(
    "href",
    "https://www.youtube.com/channel/UCalice",
  );

  await settings.getByLabel("Send each recording after the broadcast ends").check();
  await settings.getByLabel("Who can watch them on YouTube").selectOption("Anyone with the link");
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByText("Saved.", { exact: true })).toBeVisible();

  await row.getByRole("button", { name: "Send to YouTube" }).click();
  await expect(row.getByText("Waiting to be sent to YouTube.")).toBeVisible();
  await expect(row.getByRole("button", { name: /YouTube/ })).toBeHidden();
  upload("uploading", { percent: 45 });
  await page.clock.runFor(15_000);
  await expect(row.getByText("Sending to YouTube, 45%.")).toBeVisible();
  upload("failed", { note: "Verify your channel, then try again." });
  await page.clock.runFor(15_000);
  await expect(row.getByText("Verify your channel, then try again.")).toBeVisible();
  await row.getByRole("button", { name: "Send to YouTube again" }).click();
  await expect(row.getByText("Waiting to be sent to YouTube.")).toBeVisible();
  upload("done", { percent: 100, url: "https://www.youtube.com/watch?v=video-1" });
  await page.clock.runFor(15_000);
  await expect(row.getByRole("link", { name: "Watch" })).toHaveAttribute(
    "href",
    "https://www.youtube.com/watch?v=video-1",
  );

  // YouTube stopped taking the link.
  youTube = { ...youTube, problem: "Link your channel again.", uploads: {} };
  await page.reload();
  await expect(settings.getByRole("alert")).toHaveText("Link your channel again.");
  await expect(settings.getByRole("button", { name: "Link again" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Send to YouTube" })).toBeHidden();
  await settings.getByRole("button", { name: "Unlink" }).click();
  await expect(panel.getByText(/YouTube is unlinked/)).toBeVisible();
  await expect(settings.getByRole("button", { name: "Link a YouTube channel" })).toBeVisible();

  const one = `/api/vods/alice.hang/${recording.id}/youtube`;
  expect(calls).toEqual([
    ["POST", "/api/channel/youtube/link", null],
    ["PATCH", "/api/channel/youtube", { auto: true, privacy: "unlisted" }],
    ["POST", one, null],
    ["POST", one, null],
    ["DELETE", "/api/channel/youtube", null],
  ]);
});
