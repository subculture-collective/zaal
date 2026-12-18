import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";

test("a banned viewer appeals to the streamer and sees the decision", async ({ page, browser }) => {
  const run = unique(),
    viewer = `fan_${run}`,
    owner = `host_${run}`,
    broadcast = `${owner}.hang`;
  const host = await browser.newPage();
  await signUp(page, viewer);
  await signUp(host, owner, "streamer");
  await page.goto(`${control.webUrl}/chat.html?broadcast=${broadcast}`);
  await page.getByLabel("Message", { exact: true }).fill("please review this");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await host.goto(`${control.webUrl}/moderate.html?broadcast=${broadcast}`);
  await host
    .getByRole("list", { name: "Messages", exact: true })
    .getByRole("button", { name: viewer })
    .click();
  await host.getByRole("button", { name: "Ban", exact: true }).click();
  await expect(page.locator("#blocked")).toContainText("banned");
  await page.goto(`${control.webUrl}/channel.html?name=${owner}`);
  await page.getByLabel("Appeal your chat ban").fill("Please reconsider");
  await page.getByRole("button", { name: "Send appeal" }).click();
  await expect(page.getByText(/Awaiting review/)).toBeVisible();
  await host.goto(`${control.webUrl}/moderate.html`);
  await host.getByText("Ban appeals", { exact: true }).click();
  await expect(host.getByText("Please reconsider")).toBeVisible();
  await host.getByText("Channel history", { exact: true }).click();
  await expect(host.getByText(/please review this/)).toBeVisible();
  await host.getByRole("combobox", { name: "Decision" }).selectOption("unban");
  await host.getByLabel(`Reply to ${viewer}`).fill("Welcome back");
  await host.getByRole("button", { name: "Send decision" }).click();
  await expect(host.getByText("No open appeals.")).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Welcome back/)).toBeVisible();
  await host.close();
});
