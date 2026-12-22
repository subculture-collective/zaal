// The desk's activity log: a streamer reads their channel's entries, filters them and pages back.
import { chatSocket, expect, test } from "./api.ts";

test("a streamer reads, filters and pages the channel's activity", async ({ page }) => {
  const asked: unknown[] = [];
  const at_ms = Date.now() - 3 * 60_000;
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const replies: Record<string, unknown> = {
      "/api/me": { name: "alice", role: "streamer", email: "alice@example.com" },
      "/api/chat/token": { token: "light", name: "alice" },
    };
    // The page's other panels have nothing to show here.
    const found = replies[pathname];
    return route.fulfill(found ? { json: found } : { status: 404, json: { error: "not here" } });
  });
  const changes = [{ field: "title", old: "Old", new: "New" }];
  await chatSocket(page, {
    "chat:activity": (call: { kind: string; before: number }) => {
      asked.push(call);
      if (call.before)
        return { actions: [{ seq: 1, type: "ban", at_ms, moderator: "mona", user: "bob" }] };
      if (call.kind) return { actions: [] };
      return {
        actions: [{ seq: 9, type: "channel_info", at_ms, moderator: "alice", changes }],
        before: 5,
      };
    },
  });
  await page.goto("/desk#activity-log");

  const panel = page.locator("section", {
    has: page.getByRole("heading", { name: "Activity log" }),
  });
  const rows = panel.getByRole("listitem");
  await expect(rows).toHaveText(["alice changed title from “Old” to “New” 3 minutes ago"]);
  await panel.getByRole("button", { name: "Show older" }).click();
  await expect(rows).toHaveText([/^alice changed/, "mona banned bob 3 minutes ago"]);
  await panel.getByLabel("Show").selectOption({ label: "Giveaways" });
  await expect(panel.getByText("Nothing yet.")).toBeVisible();
  expect(asked).toEqual([
    { channel: "chat:alice.hang", kind: "", before: 0 },
    { channel: "chat:alice.hang", kind: "", before: 5 },
    { channel: "chat:alice.hang", kind: "giveaways", before: 0 },
  ]);
});

test("a streamer reads the moderation figures of a stream and of a range", async ({ page }) => {
  const asked: { from_ms: number; to_ms: number }[] = [];
  const none = { deleted: 0, warns: 0, timeouts: 0, bans: 0, terms: 0, settings: 0 };
  const stream = {
    id: 3,
    title: "Kiln night",
    started_at: "2026-10-20T18:00:00Z",
    ended_at: "2026-10-20T20:00:00Z",
  };
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const replies: Record<string, unknown> = {
      "/api/me": { name: "alice", role: "streamer", email: "alice@example.com" },
      "/api/chat/token": { token: "light", name: "alice" },
      "/api/channel/streams": { streams: [stream] },
    };
    const found = replies[pathname];
    return route.fulfill(found ? { json: found } : { status: 404, json: { error: "not here" } });
  });
  await chatSocket(page, {
    "chat:activity": { actions: [] },
    "chat:figures": (call: { from_ms: number; to_ms: number }) => {
      asked.push(call);
      // The stream is counted in part; the log no longer holds the last year's start.
      const first = asked.length === 1;
      return {
        total: { ...none, deleted: 4, bans: 1, terms: 2 },
        moderators: [{ ...none, id: "u1", name: "mona", deleted: 1, bans: 1, terms: 2 }],
        automatic: { ...none, deleted: 3 },
        kept_from_ms: first ? 1 : Date.now() - 30 * 86_400_000,
        ...(first && { counted_from_ms: Date.parse("2026-10-20T19:00:00Z") }),
        terms_uncounted: !first,
      };
    },
  });
  await page.goto("/desk#activity-log");

  const panel = page.locator("section", {
    has: page.getByRole("heading", { name: "Moderation figures" }),
  });
  await expect(panel.getByLabel("Figures for")).toHaveValue("stream:3");
  await expect(panel.getByText(/These figures are partial/)).toBeVisible();
  await expect(panel.locator("dl > div", { hasText: "Messages deleted" })).toContainText("4");
  await expect(panel.locator("dl > div", { hasText: "Terms added" })).toContainText("2");
  const rows = panel.getByRole("table", { name: "Actions by moderator" }).locator("tbody tr");
  await expect(rows).toHaveText(["mona100120", "Automatic300000"]);
  await panel.getByLabel("Figures for").selectOption({ label: "Last 12 months" });
  await expect(panel.getByText(/Anything before that is not counted/)).toBeVisible();
  await expect(panel.getByText(/These figures are partial/)).toHaveCount(0);
  await expect(panel.getByText(/did not record how many terms were added/)).toBeVisible();
  expect(asked[0]).toEqual({
    channel: "chat:alice.hang",
    from_ms: Date.parse(stream.started_at),
    to_ms: Date.parse(stream.ended_at) + 1,
  });
});
