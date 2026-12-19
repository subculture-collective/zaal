import { expect, test } from "@playwright/test";

test("demo needs no pairing or channel requests", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/")) requests.push(request.url());
  });
  await page.goto("/presentation.html?demo=1");
  await expect(page.getByText("Starting Soon")).toBeVisible();
  await expect(page.locator("time")).toHaveText(/\d+:\d\d/);
  expect(requests).toEqual([]);
});

test("desk enables, updates and clears a paired presentation", async ({ context, page }) => {
  let state = {};
  await context.route("**/api/**", (route) => {
    const req = route.request();
    switch (new URL(req.url()).pathname) {
      case "/api/me":
        return route.fulfill({ json: { name: "Alice", role: "streamer" } });
      case "/api/channel/presentation":
        if (req.method() === "PUT") state = req.postDataJSON();
        return route.fulfill({ json: state });
      case "/api/channel/events/source":
        return route.fulfill({
          json: { token: "test", channel: "events:alice", credential: "paired" },
        });
      case "/api/channel/presentation/source":
        expect(req.headers().authorization).toBe("Bearer paired");
        return route.fulfill({ json: state });
      default:
        return route.fulfill({ status: 503 });
    }
  });
  await page.goto("/desk#overlays");
  await page.getByLabel("Screen title").fill("Evening");
  await page.getByLabel("Up next").fill("Concert");
  await page.getByLabel("Link", { exact: true }).fill("https://example.com");
  await page.getByLabel(/Count down/).fill("2030-01-01T12:00");
  await page.getByText("Enable screen").click();
  await expect(page.getByText("Presentation saved.")).toBeVisible();
  const obs = await context.newPage();
  await obs.routeWebSocket("**/connection/websocket", () => {});
  await obs.goto("/presentation.html");
  await obs.getByLabel("Pairing code").fill("sample");
  await obs.getByRole("button", { name: "Pair" }).click();
  await expect(obs.getByText("Starting Soon")).toBeVisible();
  await expect(obs.getByText("Evening")).toBeVisible();
  await expect(obs.getByText(/Concert/)).toBeVisible();
  await expect(obs.getByText("https://example.com")).toBeVisible();
  await expect(obs.locator("time")).toBeVisible();
  for (const [screen, name] of [
    ["brb", "Be Right Back"],
    ["ending", "Ending"],
  ]) {
    await page.getByRole("combobox", { name: "Screen" }).selectOption(screen);
    await page.getByText("Update screen").click();
    await expect(obs.getByText(name)).toBeVisible();
  }
  await page.getByText("Clear screen").click();
  await expect(obs.locator("#overlay")).toBeEmpty();
  await expect(obs.locator("body")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});
