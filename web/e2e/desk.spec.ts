import { expect, test } from "@playwright/test";
import { openSection } from "./sections.ts";

for (const role of ["guest", "viewer", "moderator", "streamer", "admin"]) {
  test(`producer desk access for ${role}`, async ({ page }) => {
    let saved: unknown;
    let grants = 0;
    await page.routeWebSocket("**/connection/websocket", (socket) => {
      socket.onMessage((message) => {
        // One frame can hold several commands, one to a line.
        for (const line of String(message).split("\n").filter(Boolean)) {
          const command = JSON.parse(line);
          if (!command.connect) continue;
          socket.send(
            JSON.stringify({
              id: command.id,
              connect: { client: "desk", subs: { "events:alice": {} } },
            }),
          );
          socket.send(
            JSON.stringify({
              push: {
                channel: "events:alice",
                pub: { data: { id: "sample", at: 1000000, type: "title", value: "Opening set" } },
              },
            }),
          );
        }
      });
    });
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/me")
        return route.fulfill({
          status: role === "guest" ? 401 : 200,
          json: { name: "Alice", role },
        });
      if (path === "/api/directory")
        return route.fulfill({
          json: {
            channels: [
              {
                broadcast: "alice.hang",
                name: "Alice",
                title: "Live",
                category: "Music",
                tags: [],
                viewers: 1,
              },
            ],
          },
        });
      if (path === "/api/channel/events/token") {
        grants++;
        if (role === "streamer")
          return route.fulfill({ json: { channel: "events:alice", token: "test" } });
        return route.fulfill({ status: 503 });
      }
      if (path === "/api/channels/alice/info") {
        if (route.request().method() === "PUT") saved = route.request().postDataJSON();
        return route.fulfill({
          json: saved ?? {
            title: "Old",
            category: "Music",
            tags: [],
            language: "",
            mature: false,
            about: "Keep me",
          },
        });
      }
      return route.fulfill({ status: 404 });
    });
    await page.goto("/desk?broadcast=bob.hang");
    if (role !== "streamer" && role !== "admin") {
      await expect(page.getByText(/Sign in as a channel owner/)).toBeVisible();
      await expect(page.getByLabel("Stream title")).toHaveCount(0);
      expect(grants).toBe(0);
      return;
    }
    await expect(page.getByText("alice · On air")).toBeVisible();
    // The chat token endpoint is unavailable. The rest of the desk still works.
    await expect(page.getByText("Raid mode status unavailable.")).toBeVisible();
    await expect(
      page.getByText(role === "streamer" ? /title Opening set/ : /Events unavailable/),
    ).toBeVisible();
    // The Channel section has a fuller form with the same fields; this is the quick one.
    const live = page.locator('[data-section="live"]');
    await live.getByLabel("Stream title").fill("Concert");
    await live.getByLabel("Category", { exact: true }).fill("Live music");
    await live.getByLabel("Tags").fill("jazz, #live");
    await live.getByLabel("Language").selectOption("en");
    await live.getByLabel(/Mature/).check();
    await live.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Stream details saved.")).toBeVisible();
    expect(saved).toEqual({
      title: "Concert",
      category: "Live music",
      tags: ["jazz", "live"],
      language: "en",
      mature: true,
      about: "Keep me",
    });
    await openSection(page, "Overlays and goals");
    const url = new URL("/overlay.html?broadcast=alice.hang", page.url()).href;
    await expect(page.getByLabel("Browser source URL")).toHaveValue(url);
    await expect(page.getByText("Preview chat")).toHaveAttribute("href", url);
    await page.getByText("Send test event").click();
    await expect(page.locator('iframe[title="Test events"]')).toHaveAttribute(
      "src",
      "/overlay.html?demo=1",
    );
  });
}

test("the owner deck refetches on reconnect and shows risk without a summary", async ({ page }) => {
  let disconnect: (() => Promise<void>) | undefined;
  let reconnected = false;
  let connections = 0;
  await page.routeWebSocket("**/connection/websocket", (socket) => {
    socket.onMessage((message) => {
      // One frame can hold several commands, one to a line.
      for (const line of String(message).split("\n").filter(Boolean)) {
        const command = JSON.parse(line);
        if (command.connect?.token !== "test") continue;
        connections++;
        if (disconnect) reconnected = true;
        socket.send(
          JSON.stringify({
            id: command.id,
            connect: { client: "desk", subs: { "events:alice": {} } },
          }),
        );
        disconnect = () => socket.close({ code: 1001 });
      }
    });
  });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/channel/events/token") {
      return route.fulfill({ json: { channel: "events:alice", token: "test" } });
    }
    if (path === "/api/channels/alice/deck")
      return route.fulfill({
        json: {
          items: [
            {
              id: "one",
              url: "https://example.org",
              title: "One",
              segment: "Opening",
              enrichment: reconnected
                ? {
                    summary: "<b>quoted</b>",
                    topics: ["music"],
                    content_warning: true,
                    credibility: "trade",
                  }
                : { dmca_risk: "high" },
            },
          ],
          can_curate: true,
          can_set_now_playing: true,
        },
      });
    return route.fulfill({ status: 404 });
  });
  await page.goto("/desk#deck");
  const panel = page.getByRole("region", { name: "Link deck" });
  await expect(panel.getByText("Live updates on")).toBeVisible();
  await panel.getByRole("button", { name: /One/ }).click();
  await expect(panel.getByText("No summary")).toBeVisible();
  await expect(panel.getByText("DMCA risk · high (advice only)")).toBeVisible();
  expect(connections).toBe(1);
  if (!disconnect) throw new Error("No owner connection");
  await disconnect();
  await expect(panel.getByText("<b>quoted</b>")).toBeVisible();
  await expect(panel.getByText("Possible graphic content")).toBeVisible();
  await expect(panel.getByText("Source rating · trade")).toBeVisible();
  await expect(panel.getByText("music")).toBeVisible();
});
