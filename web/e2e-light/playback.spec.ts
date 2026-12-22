// The producer desk's playback figures and viewer sources. The rest of the desk is unavailable here.
import { chatSocket, expect, test } from "./api.ts";

test("the desk shows each stream's playback, and says when the data has expired", async ({
  page,
}) => {
  const tier = { viewers: 3, delay_p95_s: 0.8, stalls_per_viewer_hour: 1.5 };
  const streams = [
    {
      title: "Night drive",
      started_at: "2026-01-10T18:00:00Z",
      ended_at: "2026-01-10T20:00:00Z",
      expired: false,
      playback: {
        viewers: 4,
        moq: 3,
        hls: 1,
        tiers: [{ ...tier, tier: "live", delay_p50_s: 0.35 }],
      },
    },
    {
      title: "Old show",
      started_at: "2025-12-01T18:00:00Z",
      ended_at: "2025-12-01T20:00:00Z",
      expired: true,
      playback: null,
    },
  ];
  // The moderator, VIP and match lists are arrays, not the object other chat requests get here.
  await chatSocket(page, { "chat:catches": [], "chat:moderators": [] });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/channel/playback") return route.fulfill({ json: { streams } });
    if (path === "/api/channel/sources") {
      const total = [
        { source: "following", viewers: 5 },
        { source: "outside", domain: "example.org", viewers: 2 },
      ];
      return route.fulfill({ json: { total, streams: [] } });
    }
    if (path === "/api/directory") return route.fulfill({ json: { channels: [] } });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  await page.goto("/desk#summary");
  const panel = page.getByRole("region", { name: "Playback for your viewers" });
  await expect(panel.getByText("4 viewers · 75.0% on MoQ · 25.0% on LL-HLS")).toBeVisible();
  await expect(panel.getByRole("row", { name: /^MoQ/ })).toContainText("0.35 s0.80 s1.50");
  await expect(panel.getByText("The playback data for this stream has expired.")).toBeVisible();
  const sources = page.getByRole("region", { name: "Where viewers came from" });
  await expect(sources.getByRole("row")).toHaveText([/Source/, "Following5", "example.org2"]);
});
