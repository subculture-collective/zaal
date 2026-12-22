// The desk's activity feed, as a signed-in streamer: stored history, live events, older pages,
// the filter and the popped-out window.
import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./api.ts";

const now = Date.parse("2026-01-15T20:00:00Z") * 1000;
const minute = 60_000_000;
const stored = (n: number, type: string, value = "") => ({
  id: `e${n}`,
  at: now - n * minute,
  type,
  value,
});
/** A full first page: a raid, a hidden follower, a stream announced twice, then follows. */
const newest = [
  stored(1, "raid.in", JSON.stringify({ from: "Bo", to: "Alice", viewers: 4 })),
  stored(2, "follow"),
  stored(3, "live", "alice.hang"),
  stored(4, "live", "alice.hang"),
  ...Array.from({ length: 46 }, (_, i) => stored(i + 5, "follow", `Viewer ${i + 5}`)),
];
const older = [stored(60, "redemption", "Cy redeemed Hydrate"), stored(61, "goal.reached", "10")];

/** Routed on the context, so the popped-out window is answered too. */
async function desk(context: BrowserContext, publish: { send?: (event: object) => void }) {
  await context.routeWebSocket(/\/connection\/websocket/, (socket) => {
    socket.onMessage((message) => {
      for (const line of String(message).split("\n").filter(Boolean)) {
        const command = JSON.parse(line);
        if (command.connect?.token === "events") {
          socket.send(
            JSON.stringify({
              id: command.id,
              connect: { client: "light", subs: { "events:alice": {} } },
            }),
          );
          publish.send = (data) =>
            socket.send(JSON.stringify({ push: { channel: "events:alice", pub: { data } } }));
        } else if (command.connect) {
          socket.send(JSON.stringify({ id: command.id, connect: { client: "light" } }));
        } else if (command.rpc) {
          socket.send(JSON.stringify({ id: command.id, rpc: { data: [] } }));
        }
      }
    });
  });
  await context.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/me")
      return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (url.pathname === "/api/channel/events/token")
      return route.fulfill({ json: { token: "events", channel: "events:alice" } });
    if (url.pathname === "/api/channel/events")
      return route.fulfill({ json: { events: url.searchParams.has("before") ? older : newest } });
    if (url.pathname === "/api/directory") return route.fulfill({ json: { channels: [] } });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
}

test("the desk lists history and live events, loads older ones and keeps the filter", async ({
  page,
}) => {
  const live: { send?: (event: object) => void } = {};
  await desk(page.context(), live);
  await page.goto("/desk");
  const feed = page.getByRole("region", { name: "Activity" });
  const rows = feed.getByRole("listitem");
  await expect(rows.first()).toContainText("Raid from Bo with 4 viewers");
  await expect(rows.nth(1)).toContainText("A hidden follower followed");
  // The stream announced again after a restart is listed once.
  await expect(rows.filter({ hasText: "Stream went live" })).toHaveCount(1);
  await expect(feed.getByText("Connected")).toBeVisible();

  live.send?.({ id: "new", at: now + minute, type: "follow", value: "River" });
  await expect(rows.first()).toContainText("River followed");

  await feed.getByRole("region", { name: "Events" }).evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await expect(rows.filter({ hasText: "Cy redeemed Hydrate" })).toBeVisible();
  await expect(rows.last()).toContainText("Goal of 10 reached");
  await expect(feed.getByText("No older events.")).toBeVisible();

  await feed.getByText("Filter events").click();
  await feed.getByLabel("Follows").uncheck();
  await expect(rows.filter({ hasText: "followed" })).toHaveCount(0);
  await page.reload();
  await expect(rows.first()).toContainText("Raid from Bo");
  await expect(rows.filter({ hasText: "followed" })).toHaveCount(0);
});

test("the feed pops out into a window of its own", async ({ page }) => {
  await desk(page.context(), {});
  await page.goto("/desk");
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out" }).click();
  const window = await popup;
  await expect(window.getByRole("heading", { name: "Channel activity" })).toBeVisible();
  await expect(window.getByRole("region", { name: "Events" })).toContainText(
    "A hidden follower followed",
  );
  await expect(window.getByRole("navigation")).toHaveCount(0);
});
