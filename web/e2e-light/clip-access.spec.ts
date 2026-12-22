// Who may clip: a viewer the streamer refuses has no Clip button, and the streamer sets the rule
// on the desk.
import { chatSocket, expect, test } from "./api.ts";
import { recording } from "./data.ts";

// Each case loads the page once: WebKit reports the video requests a reload cuts as page errors.
for (const allowed of [false, true]) {
  test(`a viewer who ${allowed ? "may" : "may not"} clip ${allowed ? "has" : "has no"} Clip button`, async ({
    page,
  }) => {
    await page.route("**/api/me", (route) => route.fulfill({ json: { name: "Bruno" } }));
    await page.route("**/api/channels/alice/clip-access", (route) =>
      route.fulfill({ json: { allowed } }),
    );
    await page.route("**/api/me/follow-alerts", (route) =>
      route.fulfill({ json: { alerts: [], unread: 0 } }),
    );
    await page.route("**/api/follows", (route) => route.fulfill({ json: { channels: [] } }));
    await page.route("**/api/chat/token", (route) =>
      route.fulfill({ status: 401, json: { error: "not signed in" } }),
    );
    // Wait for the answer, not for Play: a recording may start on its own and show Pause.
    const answered = page.waitForResponse("**/api/channels/alice/clip-access");
    await page.goto(`/watch/alice/recordings/${recording.id}`);
    await answered;
    await expect(page.getByRole("toolbar", { name: "Player controls" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Clip from here" })).toHaveCount(allowed ? 1 : 0);
  });
}

test("a streamer chooses who may clip", async ({ page }) => {
  const saved: unknown[] = [];
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    if (path === "/api/channel/clip-settings") {
      if (request.method() === "PUT") {
        saved.push(request.postDataJSON());
        return route.fulfill({ json: request.postDataJSON() });
      }
      return route.fulfill({ json: { enabled: true, who: "everyone", follow_days: 0 } });
    }
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk#channel");
  const form = page.getByRole("form", { name: "Who can clip" });
  await form.getByLabel("Allowed to clip").selectOption("followers");
  await form.getByLabel("Days they must have followed").fill("7");
  await form.getByRole("button", { name: "Save clip settings" }).click();
  await expect(form.getByText("Saved", { exact: true })).toBeVisible();
  await form.getByLabel("Let viewers clip this channel").uncheck();
  await expect(form.getByLabel("Allowed to clip")).toHaveCount(0);
  await form.getByRole("button", { name: "Save clip settings" }).click();
  await expect(form.getByText("Saved", { exact: true })).toBeVisible();
  expect(saved).toEqual([
    { enabled: true, who: "followers", follow_days: 7 },
    { enabled: false, who: "followers", follow_days: 7 },
  ]);
});
