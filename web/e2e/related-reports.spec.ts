import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";

test("the desk searches only on request and removes reports when access ends", async ({ page }) => {
  const owner = `host_${unique()}`;
  await signUp(page, owner, "streamer");
  const path = `${control.webUrl}/api/channels/${owner}/deck`;
  let enabled = true;
  let calls = 0;
  await page.route(path, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "story",
            url: "https://one.example/story",
            title: "Bridge repairs",
            can_search: enabled,
          },
        ],
      },
    }),
  );
  await page.route(`${path}/story/related`, (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postData()).toBeNull();
    calls++;
    if (calls === 1) return route.fulfill({ status: 429, json: { error: "Try again shortly." } });
    return route.fulfill({
      json: [
        { title: "Detours", url: "https://two.example/news" },
        { title: "Unsafe", url: "javascript:alert(1)" },
      ],
    });
  });
  await page.goto(`${control.webUrl}/desk#deck`);
  await page.getByRole("button", { name: /Bridge repairs/ }).click();
  const reports = page.getByRole("region", { name: "Related reports" });
  await expect(reports.getByText(/SearXNG/)).toBeVisible();
  expect(calls).toBe(0);
  const find = reports.getByRole("button", { name: "Find related reports" });
  await find.click();
  await expect(reports.getByRole("alert")).toHaveText("Try again shortly.");
  await find.click();
  const link = reports.getByRole("link");
  await expect(link).toHaveCount(1);
  await expect(link).toHaveText("Detours · two.example");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(link).toHaveAttribute("href", "https://two.example/news");
  enabled = false;
  await page.getByRole("button", { name: "Refresh deck" }).click();
  await expect(reports).toHaveCount(0);
  expect(calls).toBe(2);
});
