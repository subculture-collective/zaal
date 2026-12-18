import { expect, type Page, test } from "@playwright/test";
import { Centrifuge } from "centrifuge";
import { signUp, unique } from "./accounts.ts";
import { sql } from "./database.ts";
import { chat, control } from "./stack.ts";

test("only a current site admin can review a live ban and correct its effect", async ({
  page,
  browser,
}) => {
  const run = unique();
  const owner = `host_${run}`,
    target = `view_${run}`,
    admin = `boss_${run}`;
  const base = control.webUrl;
  const channel = `chat:${owner}.hang`;
  const consoleUrl = `${base}/moderate.html?broadcast=${owner}.hang`;
  const path = `${base}/api/admin/reputation/${target}`;
  const viewer = await browser.newPage(),
    staff = await browser.newPage(),
    stream = await browser.newPage();
  await signUp(viewer, target);
  await signUp(staff, `mod_${run}`, "moderator");
  await signUp(stream, owner, "streamer");
  await signUp(page, admin, "admin");
  const { id } = await (await viewer.request.get(`${base}/api/me`)).json();
  const { token } = await (await staff.request.get(`${base}/api/chat/token`)).json();
  const client = new Centrifuge(chat.gatewayUrl, { token });
  client.connect();
  try {
    await client.rpc("chat:ban", { channel, user_id: id });
  } finally {
    client.disconnect();
  }
  await page.goto(consoleUrl);
  await page.getByText("Account reputation", { exact: true }).click();
  await page.getByLabel("Account name", { exact: true }).fill(target);
  const load = page.getByRole("button", { name: "Review account" });
  await load.click();
  await expect(page.getByText(/Insufficient history · v1/)).toBeVisible();
  await page.getByRole("button", { name: "Confirm incident" }).click();
  await expect(page.getByText(/80\/100 · v1/)).toBeVisible();
  await expect(page.getByText(/Confirmed by an independent admin/)).toContainText("−20 points");

  async function denied(p: Page) {
    const requests: string[] = [];
    p.on("request", (r) => {
      if (r.url().includes("/api/admin/reputation")) requests.push(r.url());
    });
    await p.goto(consoleUrl);
    await expect(p.getByRole("status").first()).not.toHaveText("checking your account", {
      timeout: 15000,
    });
    await expect(p.getByText("Account reputation", { exact: true })).toHaveCount(0);
    await expect(p.getByText(/80\/100 · v1|Confirm incident|independent admin/)).toHaveCount(0);
    expect(requests).toEqual([]);
    const result = await p.request.get(`${path}?order=score&search=v`);
    expect(result.status()).toBe(403);
    expect(await result.text()).toBe("");
    expect(
      (await p.request.post(path, { data: { action: "exclude", source: "1/1" } })).status(),
    ).toBe(403);
    expect(Object.keys(await (await p.request.get(`${base}/api/me`)).json())).not.toContain(
      "score",
    );
  }
  await denied(viewer);
  // A group grant cannot confer site access. Simulate the future grant on
  // /me only. The server still has the viewer's ordinary session.
  await viewer.route(`${base}/api/me`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), group_admin: true } });
  });
  await denied(viewer);
  await viewer.unroute(`${base}/api/me`);
  await denied(staff);
  expect(
    Object.keys(
      await (await staff.request.get(`${base}/api/moderation/users/${target}`)).json(),
    ).sort(),
  ).toEqual(["created_at", "id", "name", "role"]);
  await denied(stream);
  await sql(
    `INSERT INTO deck_helpers SELECT a.id,b.id,true,false,false FROM users a,users b WHERE a.name='${owner}' AND b.name='${target}'`,
  );
  await denied(viewer);
  await sql(
    `INSERT INTO channel_moderators SELECT a.id,b.id FROM users a,users b WHERE a.name='${owner}' AND b.name='${target}'`,
  );
  await denied(viewer);
  await page.getByRole("button", { name: "Exclude ban" }).click();
  await expect(page.getByText(/Excluded by an admin/)).toBeVisible();
  await expect(page.getByText(/Insufficient history · v1/)).toBeVisible();
  await sql(`UPDATE users SET role='moderator' WHERE name='${admin}'`);
  await load.click();
  await expect(page.getByRole("alert")).toContainText("Check the name and your access");
  await expect(page.getByText(/Excluded by an admin|Insufficient history/)).toHaveCount(0);
  await denied(page);
  for (const p of [viewer, staff, stream]) await p.close();
});
