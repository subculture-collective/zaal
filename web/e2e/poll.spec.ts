import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { control } from "./stack.ts";

test("desk poll updates chat and a single-use paired source on free and paid votes", async ({
  page,
  browser,
}) => {
  const owner = `poll_${unique()}`;
  await signUp(page, owner, "streamer");
  const viewer = await browser.newPage();
  await signUp(viewer, `fan_${unique()}`);
  expect(
    (await viewer.request.put(`${control.webUrl}/api/channels/${owner}/follow`)).status(),
  ).toBe(204);
  await viewer.goto(`${control.webUrl}/chat.html?broadcast=${owner}.hang`);
  await expect(viewer.locator("#status")).toContainText("joined");
  await page.goto(`${control.webUrl}/desk#polls`);
  const setup = page.waitForEvent("popup");
  await page.getByText("Pair poll browser source").click();
  const popup = await setup;
  const instructions = await popup.locator("#overlay p").textContent();
  const code = instructions?.trim().split(" ").at(-1) ?? "";
  await popup.close();
  const obs = await browser.newPage();
  await obs.goto(`${control.webUrl}/poll.html`);
  await obs.getByLabel("Pairing code").fill(code);
  const paired = obs.waitForResponse((r) => r.url().endsWith("/events/source"));
  await obs.getByRole("button", { name: "Pair" }).click();
  expect((await paired).status()).toBe(200);
  const replay = await obs.request.post(`${control.webUrl}/api/channel/events/source`, {
    headers: { Authorization: `Bearer ${code}` },
  });
  expect(replay.status()).toBe(401);
  await page.getByLabel("Poll question").fill("Which map?");
  await page.getByLabel("Choices (").fill("Forest\nOcean");
  await page.getByLabel("Points per extra vote").fill("200");
  await page.getByRole("button", { name: "Start poll" }).click();
  await expect(page.getByText("Poll started. Follow the results in chat.")).toBeVisible();
  await expect(obs.getByText("Forest · 0")).toBeVisible();
  await viewer.getByRole("button", { name: "Vote for Forest" }).click();
  await expect(obs.getByText("Forest · 1")).toBeVisible();
  viewer.on("dialog", (dialog) => void dialog.accept());
  const spend = viewer.getByRole("button", { name: "Spend 200 points on Ocean" });
  await spend.click();
  await expect(obs.getByText("Ocean · 1")).toBeVisible();
  await spend.click();
  await expect(viewer.getByText("insufficient channel points")).toBeVisible();
  await obs.reload();
  await expect(obs.getByText("Ocean · 1")).toBeVisible();
  await obs.close();
  await viewer.close();
});

test("/poll starts a free-only poll that closes in chat", async ({ page }) => {
  const owner = `poll_${unique()}`;
  await signUp(page, owner, "streamer");
  await page.goto(`${control.webUrl}/chat.html?broadcast=${owner}.hang`);
  await expect(page.locator("#status")).toContainText("joined");
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("/poll 6 | Next? | North | South");
  await box.press("Enter");
  await expect(page.locator("#note")).toContainText("Poll started");
  await page.getByRole("button", { name: "Vote for North" }).click();
  await expect(page.getByText("You voted", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: /Vote for|Spend/ })).toHaveCount(0);
  await expect(page.getByText("Final results · Next?")).toBeVisible({ timeout: 10000 });
});

test("channel moderator opens the poll desk from help without owner controls", async ({
  page,
  browser,
}) => {
  const owner = `poll_${unique()}`;
  const name = `helper_${unique()}`;
  await signUp(page, owner, "streamer");
  const mod = await browser.newPage();
  await signUp(mod, name);
  await mod.goto(`${control.webUrl}/desk?channel=${owner}`);
  await expect(mod.getByText(/need permission/)).toBeVisible();
  await page.goto(control.accountUrl);
  await openSection(page, "Chat");
  await page.getByLabel("Moderator name").fill(name);
  await page.getByRole("button", { name: "Add moderator" }).click();
  await expect(page.getByRole("button", { name: `Remove ${name}` })).toBeVisible();
  await mod.goto(`${control.webUrl}/chat.html?broadcast=${owner}.hang`);
  await expect(mod.locator("#status")).toContainText("joined");
  const box = mod.getByLabel("Message", { exact: true });
  await box.fill("/help");
  await box.press("Enter");
  await mod.getByRole("link", { name: "Open poll desk" }).click();
  await mod.getByLabel("Poll question").fill("Next?");
  await mod.getByLabel("Choices (").fill("East\nWest");
  await expect(mod.getByLabel("Stream title")).toHaveCount(0);
  await mod.getByRole("button", { name: "Start poll" }).click();
  await expect(mod.getByText(/Poll started/)).toBeVisible();
  await mod.close();
});
