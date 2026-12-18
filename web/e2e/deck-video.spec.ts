import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { sql } from "./database.ts";
import { control } from "./stack.ts";

test("!video and the producer share a moderated now-playing post and cooldown", async ({
  browser,
  page,
}) => {
  const owner = `host_${unique()}`;
  const viewer = `fan_${unique()}`;
  const base = control.webUrl;
  const link = "https://example.invalid/story";
  const chat = await browser.newPage();
  try {
    await signUp(page, owner, "streamer");
    await signUp(chat, viewer);
    await sql(`INSERT INTO deck_items(channel_id,status,kind,url,normalized_url,title,moderator_notes)
      SELECT id,'approved','article','${link}','${link}','The headline','private note'
      FROM users WHERE name='${owner}'`);
    await page.goto(`${base}/desk.html`);
    const panel = page.getByRole("region", { name: "Link deck" });
    const post = panel.getByRole("button", { name: "Post to chat" });
    const play = panel.getByRole("button", { name: "Set now playing" });
    await expect(play).toBeVisible();
    await expect(post).toHaveCount(0);

    await chat.goto(`${base}/chat.html?broadcast=${owner}.hang`);
    await expect(chat.getByRole("status")).toHaveText(`joined chat:${owner}.hang as ${viewer}`);
    const input = chat.getByLabel("Message", { exact: true });
    const send = async (text: string) => {
      await input.fill(text);
      await input.press("Enter");
    };
    const replies = chat.locator("#log > *").filter({ hasText: "The headline" });
    await send("!video");
    // The following command confirms intake has caught up while the deck is idle.
    await send("!points");
    await expect(chat.locator("#log")).toContainText("channel points");
    await expect(replies).toHaveCount(0);

    await play.click();
    await expect(post).toBeVisible();
    await send("!VIDEO");
    await expect(replies).toHaveCount(1);
    await expect(replies).toContainText(link);
    await expect(replies.getByLabel("Bot", { exact: true })).toBeVisible();
    await post.click();
    await expect(panel.getByRole("alert")).toContainText("15 seconds");
    await expect(replies).toHaveCount(1);

    // Browser clock changes cannot advance the JetStream expiry.
    await page.waitForTimeout(16_000);
    await post.click();
    await expect(replies).toHaveCount(2);
    await expect(replies.last()).toContainText(link);
    await expect(chat.locator("#log")).not.toContainText("private note");
    await panel.getByRole("button", { name: "Finish" }).click();
    await expect(post).toHaveCount(0);
  } finally {
    await chat.close();
  }
});
