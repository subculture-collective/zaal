// Chat without room for the viewer. The front answers 503 then (deploy/tv/front.Caddyfile), of
// which a page sees only that its socket closes before it opened.
import { chatSocket, expect, test } from "./api.ts";

test("says that chat is not available, and joins when it is again", async ({ page }) => {
  let refused = 0;
  await page.routeWebSocket("**/connection/websocket", (socket) => {
    refused++;
    void socket.close({ code: 1011 });
  });
  await page.goto("/chat.html?broadcast=alice.hang");
  const status = page.locator(".chat-status");
  await expect(status).toHaveText("Chat is not available right now. Trying again.");
  await expect.poll(() => refused, { timeout: 15_000 }).toBeGreaterThan(1);
  await expect(status).toHaveText("Chat is not available right now. Trying again.");

  await chatSocket(page, { "chat:history": { messages: [], deleted: [], pending: [], room: {} } });
  await expect(status).toHaveText("reading chat:alice.hang; sign in to send", { timeout: 25_000 });
});
