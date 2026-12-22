import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { control } from "./stack.ts";

test("only a selected, reviewed question reaches the paired source", async ({
  page: desk,
  browser,
}) => {
  const base = control.webUrl;
  const owner = `host_${unique()}`;
  const viewer = `fan_${unique()}`;
  const mod = await browser.newPage();
  const chat = await browser.newPage();
  const obs = await browser.newPage();
  try {
    await signUp(desk, owner, "streamer");
    await signUp(mod, `mod_${unique()}`, "moderator");
    await signUp(chat, viewer);
    expect(
      (
        await desk.request.put(`${base}/api/me/deck`, { data: { enabled: true, command: "" } })
      ).status(),
    ).toBe(204);
    await mod.goto(`${base}/moderate?broadcast=${owner}.hang`);
    const filtering = mod.getByRole("region", { name: "Message filtering" });
    await filtering.getByLabel("Hold links for review").check();
    await filtering.getByRole("button", { name: "Save changes" }).click();
    await expect(filtering.locator(".mod-status")).toHaveText("Saved: Hold links for review.");

    const triage = `${base}/api/channels/${owner}/triage`;
    expect((await chat.request.get(triage)).status()).toBe(403);
    await chat.goto(`${base}/chat.html?broadcast=${owner}.hang`);
    await expect(chat.getByRole("status")).toHaveText(`joined chat:${owner}.hang as ${viewer}`);
    const question = "What about <b>this</b> https://example.invalid/story?";
    const input = chat.getByLabel("Message", { exact: true });
    await input.fill("!question e2eblockedword");
    await input.press("Enter");
    await expect(chat.getByRole("alert")).toHaveText(/blocked word/);
    await input.fill(`!question ${question}`);
    await input.press("Enter");
    const held = mod.getByRole("list", { name: "Held for review" });
    await expect(held).toContainText(question);
    expect((await (await desk.request.get(triage)).json()).questions).toEqual([]);
    await held.getByRole("button", { name: "Approve" }).click();
    await expect(held.getByRole("listitem")).toHaveCount(0);
    await mod.getByRole("link", { name: "Triage" }).click();
    const queue = mod.getByRole("list", { name: "Viewer questions" });
    await expect(queue).toContainText(question);
    await expect(mod.getByText("No pending links.")).toBeVisible();
    await input.fill("!question too soon");
    await input.press("Enter");
    await input.fill("!points");
    await input.press("Enter");
    await expect(chat.locator("#log")).toContainText("channel points");
    expect((await (await desk.request.get(triage)).json()).questions).toHaveLength(1);

    await desk.goto(`${base}/desk#deck`);
    const panel = desk.getByRole("region", { name: "Link deck" });
    await expect(panel.getByText("Live updates on")).toBeVisible();
    await expect(panel).not.toContainText(question);
    await queue.getByRole("button", { name: "Approve question" }).click();
    await expect(panel).toContainText(question);
    await expect(queue.getByRole("button", { name: "Show on overlay" })).toHaveCount(0);
    await openSection(desk, "Overlays and goals");
    await desk.getByRole("button", { name: "Get pairing code" }).click();
    const code = await desk.getByLabel("Pairing code", { exact: true }).inputValue();
    await openSection(desk, "Link deck");
    await obs.goto(`${base}/deck-overlay.html`);
    await obs.getByLabel("Pairing code").fill(code);
    const snapshot = `${base}/api/channel/deck/source`;
    const initial = obs.waitForResponse(snapshot);
    await obs.getByRole("button", { name: "Pair" }).click();
    expect(await (await initial).json()).toBeNull();
    const overlay = obs.locator("#overlay");
    const show = panel.getByRole("button", { name: "Show on overlay" });
    await show.click({ trial: true });
    const start = Date.now();
    await show.click();
    await expect(overlay).toHaveText(`Question · ${question}`, { timeout: 1000 });
    await expect(overlay.getByText(`Question · ${question}`)).toBeVisible({ timeout: 1000 });
    const delay = Date.now() - start;
    test.info().annotations.push({ type: "question to overlay", description: `${delay} ms` });
    expect(delay).toBeLessThan(1000);
    await expect(overlay.locator("b,a")).toHaveCount(0);
    await panel.getByRole("button", { name: "Hide from overlay" }).click();
    await expect(overlay).toBeEmpty({ timeout: 1000 });
    const review = await desk.context().newPage();
    await review.goto(`${base}/moderate?tab=triage`);
    await review.getByRole("button", { name: "Show on overlay" }).click();
    await expect(overlay).toContainText(question);
    await review.close();
    await panel.getByRole("button", { name: "Mark answered" }).click();
    await expect(overlay).toBeEmpty({ timeout: 1000 });
    await expect(queue.getByRole("listitem")).toHaveCount(0);
  } finally {
    await Promise.all([chat.close(), mod.close(), obs.close()]);
  }
});
