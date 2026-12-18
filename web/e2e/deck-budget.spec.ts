import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";

test("an admin saves both limits without granting access and sees monthly spend", async ({
  browser,
  page,
}) => {
  const owner = `host_${unique()}`;
  const host = await browser.newPage();
  await signUp(host, owner, "streamer");
  await signUp(page, `boss_${unique()}`, "admin");
  await page.goto(`${control.webUrl}/moderate.html?broadcast=${owner}.hang`);
  const panel = page.getByRole("region", { name: "Deck AI" });
  await panel.getByLabel("Monthly channel budget").fill("1.000123");
  await panel.getByLabel("Monthly channel call limit").fill("17");
  await panel.getByRole("button", { name: "Save AI limits" }).click();
  await expect(panel.getByText("AI limits saved.")).toBeVisible();
  await page.reload();
  await expect(panel.getByLabel("Monthly channel budget")).toHaveValue("1.000123");
  await expect(panel.getByLabel("Monthly channel call limit")).toHaveValue("17");
  await expect(panel.getByRole("button", { name: "Allow AI summaries" })).toBeVisible();
  await expect(panel.getByText("Platform · $0.000000 · 0 calls")).toBeVisible();
  await page.route("**/deck/ai", async (route) => {
    const data = await (await route.fetch()).json();
    Object.assign(data.usage, {
      mode: "cost",
      platform_limit: 3000000,
      cost_micros: 120,
      calls: 2,
      total_cost_micros: 765432,
      total_calls: 15,
      input_tokens: 73,
      output_tokens: 42,
      pause: "",
    });
    await route.fulfill({ json: data });
  });
  await panel.getByRole("button", { name: "Refresh usage" }).click();
  await expect(panel.getByText("Platform · $0.765432 · 15 calls")).toBeVisible();
  await expect(panel.getByText("Platform limit · $3.000000 per month")).toBeVisible();
  await expect(
    panel.getByText("$0.000120 · 2 calls · 73 input tokens · 42 output tokens"),
  ).toBeVisible();
  await host.close();
});

test("the producer sees why summaries stopped and can refresh after reset", async ({ page }) => {
  let pause = "This channel reached its monthly AI call limit.";
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
    if (path === "/api/channels/alice/deck")
      return route.fulfill({ json: { items: [], ai_pause: pause } });
    return route.fulfill({ status: 404 });
  });
  await page.goto("/desk.html");
  const panel = page.getByRole("region", { name: "Link deck" });
  await expect(panel.getByText(pause)).toBeVisible();
  pause = "The platform reached its monthly AI budget.";
  await panel.getByRole("button", { name: "Refresh deck" }).click();
  await expect(panel.getByText(pause)).toBeVisible();
  pause = "";
  await panel.getByRole("button", { name: "Refresh deck" }).click();
  await expect(panel.getByText("AI summaries paused.")).toHaveCount(0);
});
