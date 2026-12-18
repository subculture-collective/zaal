import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { sql } from "./database.ts";
import { control } from "./stack.ts";

test("the deck team shares availability independently of approved links", async ({
  browser,
  page,
}) => {
  const run = unique();
  const owner = `host_${run}`;
  const helper = `help_${run}`;
  const member = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const base = control.webUrl;
  const deck = `${base}/api/channels/${owner}/deck`;
  const grant = `${base}/api/me/deck/helpers/${helper}`;
  const board = page.getByRole("region", { name: "Team availability" });
  const shared = member.getByRole("region", { name: "Team availability" });
  await signUp(page, owner, "streamer");
  await signUp(member, helper);
  await page.goto(`${base}/desk.html`);
  await board.getByLabel("Availability note").fill("covering chat");
  await board.getByRole("button", { name: /Green/ }).click();
  await expect(board.getByRole("listitem")).toContainText("Green · covering chat");

  const desk = `${base}/desk.html?channel=${owner}`;
  await member.goto(desk);
  await expect(member.getByText("Deck access required.")).toBeVisible();
  await expect(shared).toHaveCount(0);
  expect((await member.request.get(`${deck}/availability`)).status()).toBe(403);

  expect((await page.request.put(grant, { data: { can_triage: true } })).status()).toBe(204);
  await member.reload();
  await expect(shared.getByRole("listitem")).toContainText("Green · covering chat");
  await expect(member.getByText("Deck access required.")).toBeVisible();
  expect((await member.request.get(deck)).status()).toBe(403);
  expect((await member.request.post(`${deck}/token`)).status()).toBe(403);
  expect((await member.request.get(`${base}/api/me/deck`)).status()).toBe(403);
  await shared.getByLabel("Availability note").fill("back soon");
  await shared.getByRole("button", { name: /Yellow/ }).click();
  await expect(shared.getByText(/Yellow · back soon/)).toBeVisible();
  await board.getByRole("button", { name: "Refresh availability" }).click();
  await expect(board.getByText(/Yellow · back soon/)).toContainText(helper);
  await shared.getByRole("button", { name: /Red/ }).click();
  await expect(shared.getByRole("listitem").filter({ hasText: helper })).toContainText("Red");
  await expect(shared).not.toContainText("back soon");
  expect(
    await shared.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= 390,
    ),
  ).toBe(true);

  expect((await page.request.delete(grant)).status()).toBe(204);
  await shared.getByRole("button", { name: "Refresh availability" }).click();
  await expect(shared).toHaveCount(0);
  await expect(member.getByText("covering chat", { exact: false })).toHaveCount(0);
  await board.getByRole("button", { name: "Refresh availability" }).click();
  await expect(board.getByRole("listitem")).toHaveCount(1);
  await expect(board.getByRole("listitem")).toContainText(owner);
  await member.close();

  // Move the deadline close enough to see expiry on the open desk before its next poll.
  await sql(`UPDATE deck_availability SET expires_at=now()+interval '2 seconds'
    WHERE channel_id=(SELECT id FROM users WHERE name='${owner}')`);
  await board.getByRole("button", { name: "Refresh availability" }).click();
  await expect(board.getByText("No one has set a status yet.")).toBeVisible();
  await expect
    .poll(async () => (await page.request.get(`${deck}/availability`)).json())
    .toEqual([]);
});
