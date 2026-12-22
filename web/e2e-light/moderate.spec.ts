import { chatSocket, expect, test } from "./api.ts";

test("the result of an action taken while the channel loads is not replaced", async ({ page }) => {
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/me") return route.fulfill({ json: { name: "mo", role: "moderator" } });
    if (pathname === "/api/chat/token") return route.fulfill({ json: { token: "t", name: "mo" } });
    if (pathname === "/api/reports") return route.fulfill({ json: { reports: [] } });
    if (pathname.endsWith("/watch/warnings")) return route.fulfill({ json: [] });
    return route.fallback();
  });
  let finish = () => {};
  const loaded = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const held = { id: "1", user_id: "u1", user: "sam", text: "see this link", received_at_ms: 1 };
  await chatSocket(page, {
    "chat:history": { messages: [{ ...held, id: "2", text: "hello" }] },
    "chat:pending": () => loaded.then(() => ({ messages: [held] })),
    "chat:delete": {},
  });
  await page.goto("/moderate?broadcast=alice.hang");

  await page
    .getByRole("list", { name: "Messages" })
    .getByRole("button", { name: "Delete" })
    .click();
  const status = page.getByRole("status").first();
  await expect(status).toHaveText("done: delete");
  finish();
  await expect(page.getByRole("list", { name: "Held for review" })).toContainText("see this link");
  await expect(status).toHaveText("done: delete");
});

test("a moderator sets the chat modes on the console, and no screening rules", async ({ page }) => {
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/me") return route.fulfill({ json: { name: "mo", role: "moderator" } });
    if (pathname === "/api/chat/token") return route.fulfill({ json: { token: "t", name: "mo" } });
    if (pathname === "/api/reports") return route.fulfill({ json: { reports: [] } });
    if (pathname.endsWith("/watch/warnings")) return route.fulfill({ json: [] });
    return route.fallback();
  });
  const sent: unknown[] = [];
  await chatSocket(page, {
    "chat:history": {
      messages: [],
      room: { slow_seconds: 0, followers_only: false, followers_seconds: 0, emote_only: false },
    },
    "chat:pending": { messages: [] },
    "chat:links": (args: unknown) => {
      sent.push(args);
      return { type: "links", hold_links: true };
    },
  });
  await page.goto("/moderate?broadcast=alice.hang");

  const filtering = page.getByRole("region", { name: "Message filtering" });
  await filtering.getByLabel("Hold links for review").check();
  await filtering.getByRole("button", { name: "Save changes" }).click();
  await expect(filtering.locator(".mod-status")).toHaveText("Saved: Hold links for review.");
  expect(sent).toEqual([{ channel: "chat:alice.hang", hold: true }]);
  await expect(page.getByRole("region", { name: "Presets" })).toHaveCount(0);
  await expect(page.getByLabel("Blocked terms")).toHaveCount(0);
});
