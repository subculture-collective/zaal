import { expect, test } from "@playwright/test";

test("demo shows samples without a grant", async ({ page }) => {
  const calls: string[] = [];
  await page.route("**/api/**", (route) => {
    calls.push(route.request().url());
    return route.abort();
  });
  await page.goto("/goals.html?demo=1");
  await expect(page.locator("progress")).toHaveJSProperty("value", 72);
  await expect(page.locator("aside")).toContainText("Welcome");
  expect(calls).toEqual([]);
});

test("paired source refreshes follower count and clears both displays", async ({ page }) => {
  let followers = 4;
  let cleared = false;
  let publish: (() => void) | undefined;
  await page.routeWebSocket("**/connection/websocket", (socket) => {
    socket.onMessage((msg) => {
      const command = JSON.parse(String(msg));
      if (!command.connect) return;
      socket.send(
        JSON.stringify({
          id: command.id,
          connect: { client: "obs", subs: { "events:alice": {} } },
        }),
      );
      publish = () =>
        socket.send(
          JSON.stringify({
            push: {
              channel: "events:alice",
              pub: { data: { id: "follow", at: 42, type: "follow" } },
            },
          }),
        );
    });
  });
  await page.route("**/api/channel/events/source", (route) =>
    route.fulfill({ json: { token: "sample", channel: "events:alice", credential: "test" } }),
  );
  await page.route("**/api/goals/alice", (route) =>
    route.fulfill({
      json: cleared
        ? { kind: "", items: [] }
        : {
            kind: "followers",
            followers,
            label: "Followers",
            target: 10,
            items: ["Zebra", "<b>Alpha</b>"],
          },
    }),
  );
  await page.goto("/goals.html");
  await page.getByLabel("Pairing code").fill("test");
  await page.getByRole("button", { name: "Pair" }).click();
  await expect(page.locator("aside")).toHaveText("Zebra • <b>Alpha</b>");
  await expect(page.locator("progress")).toHaveJSProperty("value", 4);
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(1);
  await expect.poll(() => !!publish).toBe(true);
  followers = 5;
  publish?.();
  await expect(page.locator("progress")).toHaveJSProperty("value", 5);
  cleared = true;
  await expect(page.locator("progress,aside")).toHaveCount(0, { timeout: 15000 });
});

test("desk saves a custom goal and clears it without removing ticker items", async ({ page }) => {
  let saved = { kind: "", items: [] };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { role: "streamer", name: "Alice" } });
    if (path === "/api/channels/alice/goals") {
      if (route.request().method() === "PUT") saved = route.request().postDataJSON();
      return route.fulfill({ json: saved });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto("/desk#overlays");
  await page.getByLabel("Goal type").selectOption("custom");
  await page.getByLabel("Goal label").fill("Wins");
  await page.getByLabel("Current value").fill("3");
  await page.getByLabel("Target").fill("12");
  await page.getByLabel("Ticker items").fill("First\nSecond");
  await page.getByText("Save goal and ticker").click();
  await expect
    .poll(() => saved)
    .toEqual({ kind: "custom", label: "Wins", current: 3, target: 12, items: ["First", "Second"] });
  await page.getByLabel("Goal type").selectOption("");
  await page.getByText("Save goal and ticker").click();
  await expect.poll(() => saved.kind).toBe("");
  expect(saved.items).toEqual(["First", "Second"]);
});
