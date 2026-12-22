// The producer desk's quick actions (#772): the strip and its saved set, one call for each kind of
// action, and the toggles' state. The streamer is answered by the screenshot suite's fixtures, on
// top of this suite's.
import type { Page } from "@playwright/test";
import { signInAsStreamer } from "../e2e-visual/streamer.ts";
import { chatSocket, expect, test } from "./api.ts";

const strip = (page: Page) => page.getByRole("region", { name: "Quick actions" });
const action = (page: Page, name: string | RegExp) =>
  strip(page).locator(".quick-actions-strip").getByRole("button", { name });

/** The desk with a chat service that keeps slow mode, and the calls it was sent. */
async function open(page: Page) {
  await signInAsStreamer(page);
  const calls: unknown[] = [];
  // These replies replace the screenshot fixtures', so the desk's other chat reads are here too.
  await chatSocket(page, {
    "chat:catches": [],
    "chat:commands": { prefix: "!", lines: "" },
    "chat:moderators": [],
    "chat:history": {
      messages: [],
      room: { slow_seconds: 0, followers_only: true, followers_seconds: 600, emote_only: false },
    },
    "chat:raidmode": {},
    "chat:slow": (data: { seconds: number }) => {
      calls.push(data);
      return { type: "slow", slow_seconds: data.seconds };
    },
    "chat:clear": (data: unknown) => {
      calls.push(data);
      return { type: "clear" };
    },
  });
  await page.goto("/desk");
  return calls;
}

test("toggles show the chat's modes, and change them", async ({ page }) => {
  const calls = await open(page);
  const slow = action(page, /^Slow mode/);
  await expect(slow).toHaveText("Slow modeOff");
  await slow.click();
  await expect(slow).toHaveText("Slow modeOn · 30 s");
  await expect(slow).toHaveAttribute("aria-pressed", "true");
  await expect(strip(page).getByRole("status")).toHaveText("Slow mode updated.");
  expect(calls).toEqual([{ channel: "chat:alice.hang", seconds: 30 }]);
});

test("a marker and a clip say what happened, or why not", async ({ page }) => {
  await open(page);
  const sent: unknown[] = [];
  await page.route("**/api/channel/markers", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: "the channel is not live" } });
  });
  await page.route("**/api/clips", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { id: "abcdefghijkl", page: "/clips/abc" } });
  });
  await action(page, "Add marker").click();
  await expect(strip(page).getByRole("alert")).toHaveText("Add marker: the channel is not live");
  await action(page, "Clip that").click();
  await expect(strip(page).getByRole("link", { name: "Open the clip" })).toHaveAttribute(
    "href",
    "/clips/abc",
  );
  await expect(strip(page).getByRole("alert")).toHaveCount(0);
  expect(sent).toEqual([
    { channel: "alice", description: "" },
    expect.objectContaining({ broadcast: "alice.hang", duration_ms: 30_000 }),
  ]);
});

test("the streamer adds, orders and removes actions, and the set is kept", async ({ page }) => {
  const calls = await open(page);
  const buttons = strip(page).locator(".quick-actions-strip button");
  await expect(buttons).toHaveText([
    "Add marker",
    "Clip that",
    "Start a poll",
    "Raid a channel",
    /^Slow mode/,
  ]);

  await strip(page).getByText("Edit quick actions").click();
  await strip(page).getByRole("button", { name: "Add Clear chat to the strip" }).click();
  await strip(page).getByRole("button", { name: "Move Clip that earlier" }).click();
  await strip(page).getByRole("button", { name: "Remove Add marker", exact: true }).click();
  const chosen = ["Clip that", "Start a poll", "Raid a channel", /^Slow mode/, "Clear chat"];
  await expect(buttons).toHaveText(chosen);
  await page.reload();
  await expect(buttons).toHaveText(chosen);

  // Clearing chat asks first.
  await action(page, "Clear chat").click();
  await strip(page).getByRole("button", { name: "Clear", exact: true }).click();
  await expect(strip(page).getByRole("status")).toHaveText("Chat cleared.");
  expect(calls).toEqual([{ channel: "chat:alice.hang" }]);
});

test("an action that needs more opens the desk's card for it", async ({ page }) => {
  await open(page);
  const poll = action(page, "Start a poll");
  await poll.click();
  await expect(poll).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".quick-actions").getByLabel("Poll question")).toBeVisible();
  await action(page, "Raid a channel").click();
  await expect(
    page.locator(".quick-actions").getByRole("heading", { name: "Raids" }),
  ).toBeVisible();
  await expect(page.locator(".quick-actions").getByLabel("Poll question")).toHaveCount(0);
});
