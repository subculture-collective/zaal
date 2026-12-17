import { expect, test } from "@playwright/test";

test("demo stays offline and respects the visible limit", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) requests.push(r.url());
  });
  page.on("websocket", (ws) => {
    if (ws.url().includes("connection/websocket")) requests.push(ws.url());
  });
  await page.goto("/alerts.html?demo=1&max=3");
  await expect(page.locator("#overlay > div")).toHaveText([
    "River followed",
    "New clip",
    "Someone followed",
  ]);
  await page.goto("/alerts.html?demo=1&max=1");
  await expect(page.locator("#overlay > div")).toHaveText(["River followed"]);
  expect(requests).toEqual([]);
});

test("OBS pairs without cookies, displays scoped publications and renews after reload", async ({
  page,
}) => {
  const channel = "events:owner";
  let calls = 0;
  await page.route("**/api/channel/events/source", async (route) => {
    const req = route.request();
    expect(req.headers().authorization).toBe(calls++ ? "Bearer renewable" : "Bearer once");
    expect(req.headers().cookie).toBeUndefined();
    await route.fulfill({ json: { token: "scoped", channel, credential: "renewable" } });
  });
  await page.routeWebSocket("**/connection/websocket", (ws) => {
    ws.onMessage((message) => {
      const cmd = JSON.parse(String(message));
      if (!cmd.connect) return;
      expect(cmd.connect.token).toBe("scoped");
      ws.send(JSON.stringify({ id: cmd.id, connect: { client: "obs", subs: { [channel]: {} } } }));
      for (const [at, id, type, value] of [
        [1, "a", "follow", "<River>"],
        [2, "a", "follow", "duplicate"],
        [3, "b", "follow", undefined],
        [4, "c", "clip", "id"],
        [5, "d", "follow", "Sky"],
      ]) {
        ws.send(JSON.stringify({ push: { channel, pub: { data: { at, id, type, value } } } }));
      }
    });
  });
  await page.clock.install();
  await page.goto("/alerts.html?max=3");
  await page.getByLabel("Pairing code").fill("once");
  await page.getByRole("button", { name: "Pair" }).click();
  const rows = page.locator("#overlay > div");
  await expect(rows).toHaveText(["<River> followed", "Someone followed", "New clip"]);
  await page.clock.fastForward(6100);
  await expect(rows).toHaveText(["Sky followed"]);
  await page.reload();
  await expect(rows).toHaveCount(3);
  expect(calls).toBe(2);
});

test("setup keeps the one-use code off the source URL and rejects expired codes", async ({
  page,
}) => {
  await page.route("**/api/channel/events/pair", (route) =>
    route.fulfill({ json: { code: "example-code" } }),
  );
  await page.goto("/alerts.html?setup=1");
  await expect(page.getByRole("main")).toContainText("example-code");
  expect(page.url()).not.toContain("example-code");
  await page.route("**/api/channel/events/source", (route) => route.fulfill({ status: 401 }));
  await page.goto("/alerts.html");
  await page.getByLabel("Pairing code").fill("example-code");
  await page.getByRole("button", { name: "Pair" }).click();
  await expect(page.getByRole("main")).toContainText("Pair again");
  expect(page.url()).not.toContain("example-code");
  expect(await page.evaluate(() => localStorage.getItem("zaal.event-source"))).toBeNull();
});
