import { chatSocket, expect, test } from "./api.ts";

const hello = {
  id: "1",
  channel: "chat:alice.hang",
  user_id: "u1",
  user: "sam",
  color: "blue",
  badges: [],
  text: "hello",
  received_at_ms: 1,
};

test("chat asks for its history again when the service could not answer", async ({ page }) => {
  let asked = 0;
  await chatSocket(page, {
    "chat:history": () =>
      ++asked === 1
        ? Promise.reject({ code: 100, message: "internal server error", temporary: true })
        : { messages: [hello], deleted: [], pending: [], room: {} },
  });
  await page.goto("/chat.html?broadcast=alice.hang");

  await expect(page.getByText("history failed: internal server error")).toBeVisible();
  await expect(page.getByText("reading chat:alice.hang; sign in to send")).toBeVisible();
  await expect(page.getByText("hello")).toBeVisible();
  expect(asked).toBe(2);
});
