// The desk's test alert, signed in as a streamer: what it posts, and that a test event stays out
// of the desk's feed.
import { expect, test } from "./api.ts";

test("a streamer sends a test alert from the desk", async ({ page }) => {
  const sent: unknown[] = [];
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "alice", role: "streamer" } });
    if (path === "/api/channel/alerts/test") {
      sent.push(route.request().postDataJSON());
      return sent.length === 1
        ? route.fulfill({ status: 204 })
        : route.fulfill({ status: 429, json: { error: "one test alert a second" } });
    }
    // The rest of the desk says it could not load, which this test does not read.
    return route.fulfill({ status: 404 });
  });
  // Chat never connects, so the desk's chat panels stay in their loading state.
  await page.routeWebSocket("**/connection/websocket", () => {});
  await page.goto("/desk#overlays");
  await page.getByRole("combobox", { name: "Alert type" }).selectOption("raid.in");
  const button = page.getByRole("button", { name: "Send test alert" });
  await button.click();
  await expect(page.getByText("Test alert sent.")).toBeVisible();
  expect(sent).toEqual([{ type: "raid.in" }]);
  await button.click();
  await expect(page.getByText("one test alert a second")).toBeVisible();
});

test("the desk's feed leaves test events out", async ({ page }) => {
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "alice", role: "streamer" } });
    if (path === "/api/channel/events/token")
      return route.fulfill({ json: { token: "desk", channel: "events:alice" } });
    return route.fulfill({ status: 404 });
  });
  await page.routeWebSocket("**/connection/websocket", (socket) => {
    socket.onMessage((message) => {
      // Other panels' clients send several commands in one frame, one to a line.
      for (const line of String(message).split("\n").filter(Boolean)) {
        const command = JSON.parse(line);
        if (command.connect?.token !== "desk") continue;
        socket.send(
          JSON.stringify({
            id: command.id,
            connect: { client: "desk", subs: { "events:alice": {} } },
          }),
        );
        for (const data of [
          { at: 1, id: "a", type: "follow", value: "Test viewer", test: true },
          { at: 2, id: "b", type: "follow", value: "River" },
        ])
          socket.send(JSON.stringify({ push: { channel: "events:alice", pub: { data } } }));
      }
    });
  });
  await page.goto("/desk");
  await expect(page.getByText("River followed")).toBeVisible();
  await expect(page.getByText("Test viewer")).toHaveCount(0);
});
