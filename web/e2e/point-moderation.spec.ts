import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { control } from "./stack.ts";

test("a moderator adjusts points and only the owner can confirm a reset", async ({
  page,
  browser,
}) => {
  const run = unique();
  const owner = `owner_${run}`;
  const helper = `helper_${run}`;
  const viewer = `viewer_${run}`;
  await signUp(page, owner, "streamer");
  const mod = await browser.newPage();
  const fan = await browser.newPage();
  await signUp(mod, helper);
  await signUp(fan, viewer);
  const balance = async () =>
    (await fan.request.get(`${control.webUrl}/api/channels/${owner}/points`)).json();

  await page.goto(control.accountUrl);
  await openSection(page, "Chat");
  await page.getByLabel("Moderator name").fill(helper);
  await page.getByRole("button", { name: "Add moderator" }).click();
  await expect(page.getByRole("button", { name: `Remove ${helper}` })).toBeVisible();

  await mod.goto(`${control.webUrl}/desk?channel=${owner}`);
  await mod.getByLabel("Viewer name").fill(viewer);
  await expect(mod.getByRole("button", { name: "Reset all points" })).toHaveCount(0);
  await mod.getByLabel("Amount", { exact: true }).fill("80");
  await mod.getByRole("button", { name: "Grant points" }).click();
  await expect(mod.getByText(`Granted 80 points to ${viewer}.`)).toBeVisible();
  expect(await balance()).toEqual({ balance: 80 });
  await mod.getByLabel("Amount", { exact: true }).fill("30");
  await mod.getByRole("button", { name: "Remove points" }).click();
  await expect(mod.getByText(`Removed 30 points from ${viewer}.`)).toBeVisible();
  expect(await balance()).toEqual({ balance: 50 });

  await page.goto(`${control.webUrl}/desk#points`);
  const reset = page.getByRole("button", { name: "Reset all points" });
  page.once("dialog", (dialog) => void dialog.dismiss());
  await reset.click();
  expect(await balance()).toEqual({ balance: 50 });
  page.once("dialog", (dialog) => void dialog.accept());
  await reset.click();
  await expect(page.getByText(`Reset all points in ${owner}.`)).toBeVisible();
  expect(await balance()).toEqual({ balance: 0 });

  const admin = await browser.newPage();
  await signUp(admin, `admin_${run}`, "admin");
  await admin.goto(`${control.webUrl}/moderate?broadcast=${owner}.hang`);
  const log = admin.getByRole("list", { name: "Audit log" });
  await expect(log).toContainText(`${helper} granted 80 points to ${viewer} in chat:${owner}.hang`);
  await expect(log).toContainText(
    `${helper} removed 30 points from ${viewer} in chat:${owner}.hang`,
  );
  await expect(log).toContainText(
    `${owner} reset channel points for 1 viewer in chat:${owner}.hang`,
  );
  for (const p of [mod, fan, admin]) await p.close();
});
