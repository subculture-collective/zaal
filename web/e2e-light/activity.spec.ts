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
    // Other sections of the desk read these as lists, not the object other chat requests get.
    "chat:catches": [],
    "chat:moderators": [],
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
  await page.goto("/desk#activity");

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
