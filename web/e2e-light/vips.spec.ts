// The streamer's list of VIPs in the desk's Chat section, beside the moderators'.
import { chatSocket, expect, test } from "./api.ts";

test("a streamer adds and removes a VIP by name", async ({ page }) => {
  const calls: { action: string; name?: string }[] = [];
  let vips: string[] = [];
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
  await chatSocket(page, {
    // The desk's log-only matches are a list, not the object other chat requests get here.
    "chat:catches": [],
    "chat:moderators": (call: { action: string; name?: string }) => {
      calls.push({ action: call.action, name: call.name });
      if (call.action === "vip") vips = [call.name as string];
      if (call.action === "unvip") vips = [];
      return call.action === "list" ? ["mona"] : vips;
    },
  });
  await page.goto("/desk#chat");

  const panel = page.locator("section", { has: page.getByRole("heading", { name: "VIPs" }) });
  await expect(panel).toContainText("They cannot moderate.");
  await panel.getByLabel("VIP name").fill("vera");
  await panel.getByRole("button", { name: "Add VIP" }).click();
  await expect(panel.getByRole("button", { name: "Remove VIP vera" })).toBeVisible();
  await expect(panel.getByLabel("VIP name")).toHaveValue("");
  // The moderators' list is another one.
  await expect(page.getByRole("button", { name: "Remove mona" })).toBeVisible();
  await panel.getByRole("button", { name: "Remove VIP vera" }).click();
  await expect(panel.getByRole("button", { name: "Remove VIP vera" })).toHaveCount(0);
  expect(calls.filter((call) => call.action === "vip" || call.action === "unvip")).toEqual([
    { action: "vip", name: "vera" },
    { action: "unvip", name: "vera" },
  ]);
});
