// The moderation settings cards on the desk: what Default and Custom say, that a preset is shown
// before it is applied, and that a save which partly fails says which settings were saved.

import type { Page } from "@playwright/test";
import { signInAsStreamer } from "../e2e-visual/streamer.ts";
import { chatSocket, expect, test } from "./api.ts";

type Args = Record<string, unknown>;

/** Opens the section on a channel nobody has touched, and records what is saved. */
async function openSettings(page: Page) {
  const calls: [string, Args][] = [];
  let rules: Args = {};
  const mode = (name: string, event: (args: Args) => Args) => (args: Args) => {
    calls.push([name, args]);
    return { type: name, ...event(args) };
  };
  await signInAsStreamer(page);
  await chatSocket(page, {
    "chat:catches": [],
    "chat:commands": { prefix: "!", lines: "" },
    "chat:moderators": [],
    "chat:pending": { messages: [], hold_links: false },
    "chat:history": {
      messages: [],
      room: { slow_seconds: 0, followers_only: false, followers_seconds: 0, emote_only: false },
    },
    "chat:screening": (args: Args) => {
      if (args.rules) {
        rules = args.rules as Args;
        calls.push(["screening", rules]);
      }
      return rules;
    },
    "chat:slow": mode("slow", (args) => ({ slow_seconds: args.seconds })),
    "chat:followers": mode("followers", (args) => ({
      followers_only: args.on,
      followers_seconds: args.seconds,
    })),
    "chat:delay": mode("delay", (args) => ({ delay_seconds: args.seconds })),
  });
  await page.goto("/desk#mod-settings");
  const card = (name: string) => page.getByRole("region", { name, exact: true });
  return { calls, card };
}

test("a preset is listed before it is applied, and a part that fails is named", async ({
  page,
}) => {
  const { calls, card } = await openSettings(page);
  await page.route("**/api/channel/raid/settings/*", (route) =>
    route.fulfill({ status: 500, json: { error: "raid settings are unavailable" } }),
  );
  const who = card("Who can chat");
  const presets = card("Presets");
  await expect(who.getByText("Default", { exact: true })).toBeVisible();
  await expect(presets.getByText("Current: Default")).toBeVisible();

  await presets.getByRole("button", { name: "Strict" }).click();
  await expect(presets.getByRole("heading", { name: "Apply the Strict preset" })).toBeFocused();
  await expect(presets.getByRole("listitem").filter({ hasText: "Slow mode" })).toHaveText(
    "Slow mode: Off → 10 s",
  );
  expect(calls).toEqual([]);

  await presets.getByRole("button", { name: "Apply" }).click();
  const status = presets.locator(".mod-status");
  await expect(status).toContainText("Saved: Confirmed email, Blocked terms,");
  await expect(status).toContainText(
    "Could not save: Accept raids from (raid settings are unavailable).",
  );
  expect(calls.map(([name]) => name)).toEqual(["screening", "followers", "slow", "delay"]);
  await expect(who.getByText("Custom", { exact: true })).toBeVisible();
  await expect(presets.getByText("Current: Custom")).toBeVisible();

  calls.length = 0;
  await who.getByRole("button", { name: "Set to default" }).click();
  await who.getByRole("button", { name: "Apply" }).click();
  await expect(who.locator(".mod-status")).toHaveText(
    "Saved: Confirmed email, Followers-only, Slow mode.",
  );
  await expect(who.getByText("Default", { exact: true })).toBeVisible();
  expect(calls.map(([name]) => name)).toEqual(["screening", "followers", "slow"]);
});

test("advanced settings open in place, and one change saves only itself", async ({ page }) => {
  const { calls, card } = await openSettings(page);
  const who = card("Who can chat");
  const slow = who.getByLabel(/^Slow mode, seconds/);
  await expect(who.getByText("Default", { exact: true })).toBeVisible();
  await expect(slow).toBeHidden();

  await page.getByRole("button", { name: "Show all advanced settings" }).click();
  await expect(slow).toBeVisible();
  await expect(card("Message filtering").getByLabel("Capitals")).toBeVisible();
  await expect(card("Channel protection").getByLabel("Chat delay")).toBeVisible();

  const save = who.getByRole("button", { name: "Save changes" });
  await expect(save).toBeDisabled();
  await slow.fill("30");
  await save.click();
  await expect(who.locator(".mod-status")).toHaveText("Saved: Slow mode.");
  expect(calls).toEqual([["slow", { channel: "chat:alice.hang", seconds: 30 }]]);
  await expect(who.getByText("Slow mode 30 s.")).toBeVisible();
});
