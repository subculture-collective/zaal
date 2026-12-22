// The desk's moderation panels (#774): approve a held message, act on its sender, filter the
// actions the desk has seen and open the appeal inbox, all through the console's chat calls.
import { signInAsStreamer } from "../e2e-visual/streamer.ts";
import { chatSocket, expect, test } from "./api.ts";

const channel = "chat:alice.hang";
const held = {
  id: "AAAAAAAAAAAAAAAAAAAAAAAAAA",
  channel,
  user_id: "u1",
  user: "bruno",
  text: "see example.test",
  received_at_ms: Date.UTC(2026, 0, 15, 19),
  reason: "link",
};

test("the desk reviews held messages, logs actions and shows appeals", async ({ page }) => {
  await signInAsStreamer(page);
  const calls: string[] = [];
  let waiting = [held];
  const event = (type: string, extra = {}) => ({
    type,
    channel,
    user_id: "u1",
    at_ms: Date.UTC(2026, 0, 15, 19, calls.length),
    ...extra,
  });
  await chatSocket(page, {
    "chat:catches": [],
    "chat:moderators": [],
    "chat:history": { messages: [] },
    "chat:pending": () => ({ messages: waiting, hold_links: true }),
    "chat:approve": () => {
      calls.push("approve");
      waiting = [];
      return event("approve", { id: held.id });
    },
    "chat:ban": () => {
      calls.push("ban");
      return event("ban");
    },
    "chat:user": () => ({
      user_id: "u1",
      messages: [],
      actions: [event("warn", { user: "bruno", moderator: "mo", seq: 1, at_ms: 1 })],
    }),
    "chat:appeals": [
      { id: 7, user: "carl", user_id: "u2", text: "please", at_ms: 1, history: empty() },
    ],
  });

  await page.goto("/desk#review");
  const queue = page.getByRole("list", { name: "Held for review" });
  await queue.getByRole("button", { name: "bruno" }).click();
  await page.getByRole("button", { name: "Ban", exact: true }).click();
  await queue.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("No messages are waiting.")).toBeVisible();

  const log = page.getByRole("list", { name: "Moderator actions" });
  await expect(log.getByRole("listitem")).toHaveText([
    /alice approved a message from bruno/,
    /alice banned bruno/,
    /mo warned bruno/,
  ]);
  const show = page.getByRole("region", { name: "Moderator actions" }).getByRole("combobox");
  await show.selectOption("bans");
  await expect(log.getByRole("listitem")).toHaveText([/alice banned bruno/]);
  await show.selectOption("timeouts");
  await expect(page.getByText("No actions to show.")).toBeVisible();

  await page.getByText("Ban appeals", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "carl" })).toBeVisible();
  expect(calls).toEqual(["ban", "approve"]);
});

function empty() {
  return { messages: [], actions: [] };
}
