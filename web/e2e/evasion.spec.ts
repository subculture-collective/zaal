import { expect, test } from "@playwright/test";

test("only the admin console requests and decides possible evasion cases", async ({ page }) => {
  let role = "moderator";
  let requests = 0;
  const decisions: string[] = [];
  const now = Date.now();
  const row = {
    channel: "chat:room.hang",
    original: "MountainFox",
    candidate: "MountainFox2",
    banned_at: new Date(now - 60000),
    created_at: new Date(now - 30000),
    posted_at: new Date(now - 10000),
    expires_at: new Date(now + 60000),
  };
  await page.route("**/api/**", (route) => route.fulfill({ status: 404 }));
  await page.route("**/api/me", (route) => route.fulfill({ json: { role, name: "staff" } }));
  await page.route("**/api/admin/evasion", (route) => {
    requests++;
    const id = String(decisions.length).repeat(64);
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      expect(body.id).toBe(id);
      decisions.push(body.decision);
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({
      json:
        decisions.length === 2
          ? []
          : [{ ...row, id, candidate: decisions.length ? "MountainFox3" : row.candidate }],
    });
  });
  await page.goto("/moderate.html");
  await expect(page.getByRole("navigation", { name: "Moderation" })).toBeVisible();
  expect(requests).toBe(0);
  role = "admin";
  await page.reload();
  const panel = page.getByRole("region", { name: "Possible ban evasion" });
  await expect(panel).toHaveClass(/rr-block/);
  await expect(panel).toContainText("MountainFox2 in chat:room.hang");
  await panel.getByRole("button", { name: "Dismiss" }).click();
  await expect(panel).toContainText("MountainFox3");
  await panel.getByRole("button", { name: "Confirm suspicion" }).click();
  await expect(panel).toContainText("No open cases.");
  expect(decisions).toEqual(["dismiss", "confirm"]);
});
