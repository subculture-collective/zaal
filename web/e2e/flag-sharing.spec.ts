import { expect, type Page, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { control } from "./stack.ts";

test("chat arrivals respect private audiences, revocation and independent channel decisions", async ({
  browser,
}) => {
  test.setTimeout(120000);
  const run = unique();
  const host = `host_${run}`,
    peer = `peer_${run}`,
    partner = `pair_${run}`,
    later = `late_${run}`,
    fan = `fan_${run}`,
    helper = `mod_${run}`;
  const pages: Page[] = [];
  async function account(name: string, role = "streamer") {
    const p = await browser.newPage();
    pages.push(p);
    await signUp(p, name, role);
    return p;
  }
  type Group = { name: string | null; id: string; role: string };
  async function groups(p: Page, data?: object): Promise<Group[]> {
    const url = `${control.webUrl}/api/safety/groups`;
    const result = data ? await p.request.post(url, { data }) : await p.request.get(url);
    expect(result.status()).toBe(200);
    return result.json();
  }
  async function accept(p: Page) {
    const invite = (await groups(p)).find((g) => g.role === "invited");
    expect(invite).toBeDefined();
    await groups(p, { action: "accept", membership: invite?.id });
    return invite?.id;
  }
  const watch = (room: string) => `${control.webUrl}/moderate?tab=watch&broadcast=${room}.hang`;
  const warning = (p: Page) => p.getByRole("region", { name: "Shared warnings" });
  try {
    const src = await account(host),
      recipient = await account(peer),
      direct = await account(partner),
      late = await account(later),
      viewer = await account(fan, "viewer"),
      mod = await account(helper, "viewer");
    const [{ id }] = await groups(src, { action: "create", name: "Night shift" });
    const invite = (name: string) => groups(src, { action: "invite", name, membership: id });
    await invite(peer);
    const first = await accept(recipient);
    await invite(later);
    await groups(src, { action: "direct", name: partner });
    await accept(direct);
    // The recipient and a pending channel already share another group.
    const overlap = (await groups(recipient, { action: "create", name: "Weekend" })).find(
      (g) => g.name === "Weekend",
    );
    await groups(recipient, { action: "invite", membership: overlap?.id, name: later });
    const other = (await groups(late)).find((g) => g.name === "Weekend");
    await groups(late, { action: "accept", membership: other?.id });
    await recipient.goto(control.accountUrl);
    await openSection(recipient, "Chat");
    await recipient.getByLabel("Moderator name").fill(helper);
    await recipient.getByRole("button", { name: "Add moderator" }).click();
    const revoke = recipient.getByRole("button", { name: `Remove ${helper}` });
    await expect(revoke).toBeVisible();
    async function arrive(room: string) {
      await viewer.goto(`${control.webUrl}/chat.html?broadcast=${room}.hang`);
      await expect(viewer.getByRole("status")).toHaveText(`joined chat:${room}.hang as ${fan}`);
    }
    await arrive(host);
    for (const text of ["selected proof", "leave this out"]) {
      const input = viewer.getByLabel("Message", { exact: true });
      await input.fill(text);
      await input.press("Enter");
    }
    await expect(viewer.getByRole("listitem")).toHaveCount(2);
    await src.goto(watch(host));
    const log = src.getByRole("list", { name: "Watched messages" });
    await log.getByRole("checkbox").first().check();
    await log.getByRole("checkbox").last().check();
    await src.getByLabel(/Private context/).fill("private notes");
    await src.getByRole("button", { name: "Flag with evidence" }).click();
    await src.getByText("Share a warning").click();
    await src.getByLabel(/Night shift/).check();
    await src.getByLabel(/Direct partner/).check();
    await src.getByLabel("Explanation for recipients").fill("Repeated solicitation");
    await src
      .getByRole("group", { name: "Select evidence" })
      .getByLabel(/selected proof/)
      .check();
    await src.getByRole("button", { name: "Share selected evidence" }).click();
    await expect(src.getByRole("button", { name: "Stop sharing" })).toHaveCount(2);
    await mod.goto(watch(peer));
    await direct.goto(watch(partner));
    const warnings = async (p: Page, room: string) =>
      (await p.request.get(`${control.webUrl}/api/channels/${room}/watch/warnings`)).json();
    expect(await warnings(mod, peer)).toEqual([]);
    let leaked = false;
    viewer.on("websocket", (socket) =>
      socket.on("framereceived", ({ payload }) => {
        if (
          /selected proof|Repeated solicitation|private notes|Night shift|explanation|reputation|author_id|publication_id/.test(
            String(payload),
          )
        )
          leaked = true;
      }),
    );
    await arrive(peer);
    await expect(warning(mod)).toContainText("selected proof");
    expect(JSON.stringify(await warnings(mod, peer))).not.toMatch(
      /private notes|leave this out|author|moderator|address|score|Weekend|Night shift/,
    );
    await warning(mod).getByRole("button", { name: "Watch", exact: true }).click();
    await expect(warning(mod)).toContainText("watching");
    await revoke.click();
    await expect(warning(mod)).toHaveCount(0);
    await recipient.goto(watch(peer));
    await expect(warning(recipient)).toContainText("watching");
    await accept(late);
    await arrive(later);
    expect(await warnings(late, later)).toEqual([]);
    await arrive(partner);
    await expect(warning(direct)).toContainText("Repeated solicitation");
    await src
      .getByText(/Direct partner · /)
      .locator("..")
      .getByRole("button", { name: "Stop sharing" })
      .click();
    await expect(warning(direct)).toHaveCount(0);
    await src.getByText("Share a warning").click();
    await src.getByLabel(/Direct partner/).check();
    await src.getByLabel("Explanation for recipients").fill("Repeated solicitation");
    await src
      .getByRole("group", { name: "Select evidence" })
      .getByLabel(/selected proof/)
      .check();
    await src.getByRole("button", { name: "Share selected evidence" }).click();
    await expect(src.getByRole("button", { name: "Stop sharing" })).toHaveCount(2);
    expect(await warnings(direct, partner)).toEqual([]);
    await arrive(partner);
    await expect(warning(direct)).toContainText("Repeated solicitation");
    await expect(viewer.getByLabel("Message", { exact: true })).toBeEnabled();
    await warning(direct).getByRole("button", { name: "Dismiss" }).click();
    await expect(warning(direct)).toContainText("dismissed");
    await expect(warning(recipient)).toContainText("watching");
    await groups(recipient, { action: "leave", membership: first });
    await expect(warning(recipient)).toHaveCount(0);
    await invite(peer);
    await accept(recipient);
    await arrive(peer);
    expect(await warnings(recipient, peer)).toEqual([]);
    await arrive(partner);
    await warning(direct).getByText("Ban from this channel").click();
    await warning(direct).getByRole("button", { name: "Confirm channel ban" }).click();
    await expect(viewer.locator("#blocked")).toContainText("banned");
    await expect(warning(direct)).toContainText("banned");
    await warning(direct).getByLabel("Misuse report for site admins").fill("Mistaken evidence");
    await warning(direct).getByRole("button", { name: "Report misuse" }).click();
    await expect(warning(direct)).toContainText("Reported to site admins");
    const admin = await account(`boss_${run}`, "admin");
    await admin.goto(watch(host));
    const reports = admin.getByRole("region", { name: "Flag misuse reports" });
    await expect(reports).toContainText("Mistaken evidence");
    await reports.getByLabel(/Reason shown/).fill("Incorrect category");
    await reports.getByRole("button", { name: "Remove flag" }).click();
    await expect(warning(direct)).toHaveCount(0);
    await expect(src.getByText(/Site admin removed/)).toContainText("Incorrect category");
    await admin.goto(`${control.webUrl}/moderate?broadcast=${partner}.hang`);
    expect(leaked).toBe(false);
    await expect(admin.locator("#audit")).toContainText(`banned ${fan}`);
  } finally {
    for (const p of pages) await p.close();
  }
});
