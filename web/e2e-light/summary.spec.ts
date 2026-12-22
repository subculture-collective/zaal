// The desk's past broadcasts, signed in as a streamer: a stream's figures against the one
// before, its timeline, a stream nothing is known about, and playback quality.
import { AxeBuilder } from "@axe-core/playwright";
import { signInAsStreamer } from "../e2e-visual/streamer.ts";
import { expect, test } from "./api.ts";

const stream = {
  id: 2,
  started_at: "2026-01-10T18:00:00Z",
  ended_at: "2026-01-10T19:00:00Z",
  title: "Second set",
  category: "Music",
  recording: "20260110T180000Z",
  minutes: 60,
  average_viewers: 4.5,
  peak_viewers: 8,
  chat_messages: 20,
  follows: 1,
  clips: 0,
  counting: false,
};
const before = {
  ...stream,
  id: 1,
  started_at: "2026-01-09T18:00:00Z",
  ended_at: "2026-01-09T18:45:00Z",
  title: "First set",
  recording: "",
  peak_viewers: 10,
};
const empty = {
  ...before,
  minutes: 0,
  average_viewers: null,
  peak_viewers: null,
  chat_messages: null,
  follows: null,
  clips: null,
};

test("the desk shows a stream's figures, changes and timeline", async ({ page, browserName }) => {
  await signInAsStreamer(page);
  // Ahead of the fixtures for the rest of the desk.
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/channel/streams")
      return route.fulfill({ json: { streams: [stream, empty] } });
    if (path === "/api/channel/streams/2")
      return route.fulfill({
        json: {
          stream,
          previous: before,
          minutes: [
            { at: "2026-01-10T18:05:00Z", viewers: 8, chat_messages: 20, follows: 1, clips: 0 },
          ],
        },
      });
    if (path === "/api/channel/streams/1")
      return route.fulfill({ json: { stream: empty, previous: null, minutes: [] } });
    if (path === "/api/vods")
      return route.fulfill({
        json: {
          recordings: [
            {
              id: stream.recording,
              started_at: stream.started_at,
              duration_ms: 3_600_000,
              playlist: "/unused.m3u8",
            },
          ],
        },
      });
    if (path === `/api/vods/alice.hang/${stream.recording}/summary`)
      return route.fulfill({ json: { qoe: "MoQ share 85%" } });
    return route.fallback();
  });
  await page.goto("/desk#summary");
  const panel = page.locator("#summary");
  const tile = (label: string) => panel.locator(".stat-tiles > div").filter({ hasText: label });
  await expect(tile("Duration")).toHaveText("Duration1 h 00 minUp 15 min");
  await expect(tile("Peak viewers")).toHaveText("Peak viewers8Down 2");
  await expect(tile("Chat messages")).toHaveText("Chat messages20No change");
  await expect(panel.getByText("MoQ share 85%")).toBeVisible();

  const watch = "/watch/alice/recordings/20260110T180000Z?t=300";
  await expect(panel.locator(".timeline-track a")).toHaveCount(2);
  await expect(panel.getByTitle("5:00 · 1 follow")).toHaveAttribute("href", watch);
  await panel.getByText("List these moments").click();
  await expect(panel.getByRole("row")).toHaveText([/Time/, /^5:00\s*20\s*1\s*0$/]);
  await expect(panel.getByRole("link", { name: "5:00" })).toHaveAttribute("href", watch);
  // axe reads the DOM and computed styles, which the engines share.
  if (browserName === "chromium") {
    const found = await new AxeBuilder({ page }).include("#summary").analyze();
    expect(found.violations).toEqual([]);
  }

  await expect(panel.getByRole("link", { name: "Download CSV" })).toHaveAttribute(
    "href",
    "/api/channel/streams/2/minutes.csv?broadcast=alice.hang",
  );

  await panel.getByLabel("Stream").selectOption({ value: "1" });
  await expect(tile("Duration")).toHaveText("DurationNot enough data");
  await expect(tile("Follows")).toHaveText("FollowsNot enough data");
  await expect(panel.locator(".stat-tiles")).not.toContainText("0");
  await expect(panel.getByText("nothing to compare it with")).toBeVisible();
  await expect(panel.locator(".timeline")).toHaveCount(0);
});
