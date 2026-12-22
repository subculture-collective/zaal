// The desk's channel trends, signed in as a streamer: the range and its steps, the tiles that
// choose what is charted, and a period with no streams.
import { AxeBuilder } from "@axe-core/playwright";
import { signInAsStreamer } from "../e2e-visual/streamer.ts";
import { expect, test } from "./api.ts";

const stream = (day: number, average_viewers: number, follows: number) => ({
  id: day,
  started_at: `2026-01-${day}T18:00:00Z`,
  ended_at: `2026-01-${day}T19:00:00Z`,
  title: "",
  category: "",
  recording: "",
  minutes: 60,
  average_viewers,
  peak_viewers: average_viewers * 2,
  chat_messages: 100,
  follows,
  clips: 0,
  counting: false,
});

test("the desk charts a channel's trends over a range", async ({ page, browserName }) => {
  await page.clock.setFixedTime(new Date("2026-01-15T20:00:00Z"));
  await signInAsStreamer(page);
  const asked: string[] = [];
  // Ahead of the fixtures for the rest of the desk.
  await page.route("**/api/channel/streams?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const from = query.get("from");
    // Past broadcasts asks for the latest, without a range.
    if (!from) return route.fallback();
    asked.push(`${from.slice(0, 10)} ${query.get("to")?.slice(0, 10)}`);
    const all = [stream(14, 6, 3), stream(12, 3, 1)];
    return route.fulfill({
      json: { streams: all.filter((s) => s.started_at >= from) },
    });
  });
  await page.goto("/desk#trends");
  const panel = page.getByRole("region", { name: "Channel trends" });
  const tile = (name: string) => panel.getByRole("button", { name });
  await expect(tile("Average viewers")).toHaveText("Average viewers4.5");
  await expect(tile("Peak viewers")).toHaveText("Peak viewers12");
  await expect(tile("Follows")).toHaveText("Follows4");
  await expect(tile("Time streamed")).toHaveText("Time streamed2 h 00 min");
  await expect(tile("Chat messages")).toHaveText("Chat messages200");
  await expect(panel.getByText("Dec 17, 2025 to Jan 15, 2026")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Next" })).toBeDisabled();
  await expect(panel.getByRole("link", { name: "What these figures mean" })).toHaveAttribute(
    "href",
    "/docs/#figures",
  );

  await expect(tile("Average viewers")).toHaveAttribute("aria-pressed", "true");
  await tile("Follows").click();
  await expect(tile("Follows")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("img", { name: /^Follows by day\. Highest: 3/ })).toBeVisible();
  await panel.getByText("Show as a table").click();
  await expect(panel.getByRole("row")).toHaveCount(31);
  await expect(panel.getByRole("row", { name: /Jan 14/ })).toHaveText(/3$/);
  await panel.getByLabel("Chart by").selectOption("month");
  await expect(panel.getByRole("row")).toHaveText([/Month/, /Dec 2025\s*0/, /Jan 2026\s*4/]);
  // axe reads the DOM and computed styles, which the engines share.
  if (browserName === "chromium") {
    const found = await new AxeBuilder({ page }).include('[data-section="trends"]').analyze();
    expect(found.violations).toEqual([]);
  }

  const download = panel.getByRole("link", { name: "Download CSV" });
  const file = new URL((await download.getAttribute("href")) ?? "", page.url());
  expect(file.pathname).toBe("/api/channel/trends.csv");
  expect(file.searchParams.get("broadcast")).toBe("alice.hang");
  expect(file.searchParams.get("group")).toBe("month");
  expect(file.searchParams.get("from")?.slice(0, 10)).toBe("2025-12-17");
  expect(file.searchParams.get("tz")).toBeTruthy();

  await panel.getByLabel("Range").selectOption("7");
  await expect(tile("Follows")).toHaveText("Follows4");
  await panel.getByRole("button", { name: "Previous" }).click();
  await expect(panel.getByText("Jan 2, 2026 to Jan 8, 2026")).toBeVisible();
  await expect.poll(() => asked.at(-1)).toBe("2026-01-02 2026-01-09");
  await panel.getByRole("button", { name: "Next" }).click();
  await expect(tile("Follows")).toHaveText("Follows4");

  await panel.getByLabel("Range").selectOption("custom");
  await panel.getByLabel("From", { exact: true }).fill("2026-01-13");
  await expect(tile("Follows")).toHaveText("Follows3");
  await panel.getByLabel("To", { exact: true }).fill("2026-01-01");
  await expect(panel.getByRole("alert")).toContainText("in order");
});

test("an empty range says there is not enough data", async ({ page }) => {
  await signInAsStreamer(page);
  await page.goto("/desk#trends");
  const panel = page.getByRole("region", { name: "Channel trends" });
  await expect(panel.getByText("Not enough data")).toBeVisible();
  await expect(panel.locator(".stat-tiles")).toHaveCount(0);
});
