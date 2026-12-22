// The desk's stats strip, signed in as a streamer: the figures while live, Offline once the
// stream ends, and hidden tiles staying hidden.
import { expect, test } from "./api.ts";

test("the desk shows live stats, and keeps a hidden tile hidden", async ({ page }) => {
  let stats: object = {
    live: true,
    seconds: 3600,
    viewers: 12,
    follows: 3,
    ingest: { state: "low", kbps: 640 },
  };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/channel/stats") return route.fulfill({ json: stats });
    // The rest of the desk says it could not load, which this test does not read.
    return route.fulfill({ status: 404 });
  });
  await page.routeWebSocket("**/connection/websocket", () => {});
  await page.goto("/desk#overlays");
  const strip = page.getByRole("region", { name: "Live stats" });
  await expect(strip.getByRole("definition")).toHaveText([
    /^1:00:\d\d$/,
    "12",
    "3",
    "640 kbps",
    "Low",
  ]);

  await strip.getByText("Choose stats").click();
  await strip.getByRole("checkbox", { name: "Viewers" }).uncheck();
  await expect(strip.getByRole("term")).toHaveText([
    "Session time",
    "Follows this stream",
    "Ingest bitrate",
  ]);

  stats = { live: false };
  // The next reading, within ten seconds.
  await expect(strip.getByRole("definition")).toHaveText(["Offline", "Offline", "Offline"], {
    timeout: 10_000,
  });

  await page.reload();
  await expect(strip.getByRole("term")).toHaveText([
    "Session time",
    "Follows this stream",
    "Ingest bitrate",
  ]);
});
