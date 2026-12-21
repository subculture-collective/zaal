import { expect, type Page, test } from "@playwright/test";
import { unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { signUpStreamer } from "./streamer.ts";

test("private groups and direct partners in separate channel settings sessions", async ({
  browser,
  page,
}) => {
  const delegate = await browser.newPage();
  const peer = await browser.newPage();
  const hostName = `host_${unique()}`;
  const adminName = `admin_${unique()}`;
  const peerName = `peer_${unique()}`;
  const panel = (p: Page) => p.getByRole("region", { name: "Private channel groups" });
  const click = (p: Page, name: string) =>
    panel(p).getByRole("button", { name, exact: true }).click();
  const invite = async (p: Page, name: string) => {
    await panel(p).getByLabel("Channel to invite").fill(name);
    await click(p, "Send invitation");
  };
  try {
    await signUpStreamer(page, hostName);
    await openSection(page, "Chat");
    await expect(panel(page).getByLabel("Group name")).toBeEnabled();
    await signUpStreamer(delegate, adminName);
    await openSection(delegate, "Chat");
    await signUpStreamer(peer, peerName);
    await openSection(peer, "Chat");
    await panel(page).getByLabel("Group name").fill("Night shift");
    await click(page, "Create group");
    const group = page.getByText("Night shift", { exact: true });
    await expect(group).toBeVisible();
    // The section stays mounted, but its private roster must be discarded.
    await openSection(page, "Live controls");
    await expect(group).toHaveCount(0);
    await page.goBack();
    await expect(group).toBeVisible();
    await invite(page, adminName);
    await click(delegate, "Accept");
    await click(page, `Make admin ${adminName}`);
    await invite(delegate, peerName);
    await expect(panel(peer)).toContainText("Night shift");
    await expect(panel(peer).getByRole("list")).toHaveCount(0);
    await click(peer, "Accept");
    await expect(panel(peer)).toContainText(`${adminName} (admin)`);
    await expect(panel(peer).getByLabel("Channel to invite")).toHaveCount(0);
    await click(delegate, `Remove member ${peerName}`);
    await expect(panel(peer)).not.toContainText("Night shift");
    await click(page, `Revoke admin for ${adminName}`);
    await expect(panel(delegate).getByLabel("Channel to invite")).toHaveCount(0);
    await click(delegate, "Leave group");
    await expect(panel(page)).not.toContainText(adminName);
    await panel(peer).getByLabel("Partner channel").fill(hostName);
    await click(peer, "Invite directly");
    await click(page, "Accept");
    await expect(panel(peer)).toContainText(`Direct connection with ${hostName}`);
    await expect(panel(peer).getByLabel("Channel to invite")).toHaveCount(0);
    await click(peer, "End connection");
    await expect(panel(page)).not.toContainText(peerName);
  } finally {
    await delegate.close();
    await peer.close();
  }
});
