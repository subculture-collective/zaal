// The desk's roles table: the channel's moderators, VIPs and deck helpers in one place, and the
// calls it makes to give and take each role.
import { chatSocket, expect, test } from "./api.ts";

const none = { can_triage: false, can_set_now_playing: false, can_curate: false };

test("a streamer filters the roles, adds one of each kind and removes after confirming", async ({
  page,
}) => {
  let roles = [
    { name: "mona", role: "moderator", changed_at: null, ...none },
    { name: "vera", role: "vip", changed_at: "2026-01-10T18:00:00Z", ...none },
  ];
  const calls: unknown[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/me/deck/helpers/hal") {
      calls.push({ path: pathname, method: request.method(), body: request.postDataJSON() });
      roles.push({
        name: "hal",
        role: "helper",
        changed_at: "2026-01-11T09:00:00Z",
        ...request.postDataJSON(),
      });
      return route.fulfill({ status: 204 });
    }
    const replies: Record<string, unknown> = {
      "/api/me": { name: "alice", role: "streamer", email: "alice@example.com" },
      "/api/me/roles": { roles },
      "/api/chat/token": { token: "light", name: "alice" },
    };
    // The page's other panels have nothing to show here.
    const found = replies[pathname];
    return route.fulfill(found ? { json: found } : { status: 404, json: { error: "not here" } });
  });
  await chatSocket(page, {
    // The desk's log-only matches are a list, not the object other chat requests get here.
    "chat:catches": [],
    "chat:moderators": (call: { action: string; name: string }) => {
      calls.push({ action: call.action, name: call.name });
      if (call.action === "unvip") roles = roles.filter((r) => r.name !== call.name);
      if (call.action === "grant")
        roles.push({ name: call.name, role: "moderator", changed_at: null, ...none });
      return [];
    },
  });
  await page.goto("/desk#roles");

  const panel = page.locator("section", { has: page.getByRole("heading", { name: "Roles" }) });
  const rows = panel.locator("tbody tr");
  await expect(rows).toHaveText([/^mona.*Moderator.*Not recorded$/, /^vera.*VIP.*Jan 10, 2026$/]);
  await panel.getByLabel("Show").selectOption({ label: "VIPs" });
  await expect(rows).toHaveText([/^vera/]);
  await panel.getByLabel("Show").selectOption({ label: "All roles" });

  await panel.getByRole("button", { name: "Add role" }).click();
  const form = panel.getByRole("form", { name: "Add a role" });
  await form.getByLabel("Account name").fill("max");
  await form.getByRole("button", { name: "Add" }).click();
  await expect(panel.getByText("max is now a moderator.")).toBeVisible();
  await expect(form).toHaveCount(0);

  await panel.getByRole("button", { name: "Add role" }).click();
  await form.getByLabel("Account name").fill("hal");
  await form.getByLabel("Role").selectOption({ label: "Deck helper" });
  await form.getByRole("button", { name: "Add" }).click();
  await expect(form.getByRole("alert")).toHaveText("Choose at least one permission.");
  await form.getByLabel("Set now playing").check();
  await form.getByRole("button", { name: "Add" }).click();
  await expect(rows.filter({ hasText: "hal" })).toContainText("Deck helper: set now playing");

  // Dismissing the question leaves the role in place.
  const remove = panel.getByRole("button", { name: "Remove vera as VIP" });
  page.once("dialog", (dialog) => void dialog.dismiss());
  await remove.click();
  await expect(remove).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await remove.click();
  await expect(remove).toHaveCount(0);
  expect(calls).toEqual([
    { action: "grant", name: "max" },
    {
      path: "/api/me/deck/helpers/hal",
      method: "PUT",
      body: { can_triage: false, can_set_now_playing: true, can_curate: false },
    },
    { action: "unvip", name: "vera" },
  ]);
});

test("the chat and deck sections point at the roles table", async ({ page }) => {
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const replies: Record<string, unknown> = {
      "/api/me": { name: "alice", role: "streamer", email: "alice@example.com" },
      "/api/me/roles": { roles: [] },
    };
    const found = replies[pathname];
    return route.fulfill(found ? { json: found } : { status: 404, json: { error: "not here" } });
  });
  await chatSocket(page, { "chat:catches": [] });
  await page.goto("/desk#chat");
  await page.locator('[data-section="chat"]').getByRole("link", { name: "Roles" }).click();
  await expect(page).toHaveURL(/#roles$/);
  await expect(page.getByText("Nobody holds a role yet.")).toBeVisible();
});
