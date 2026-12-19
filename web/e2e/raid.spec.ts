import { expect, test } from "@playwright/test";
import { signUp } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { control, raidStreams } from "./stack.ts";
import { publishSrt } from "./streamer.ts";

test("cancel a raid, then move live viewers and announce the count", async ({ page, browser }) => {
  test.setTimeout(90000);
  const target = await browser.newPage();
  await signUp(page, "raider", "streamer");
  await signUp(target, "raided", "streamer");
  const publishers = raidStreams.map((stream) => publishSrt(stream.srtUrl));
  try {
    await page.goto(`${control.webUrl}/desk#raids`);
    await target.goto(`${control.webUrl}/?broadcast=raided.hang`);
    const viewer = await browser.newPage();
    await viewer.goto(`${control.webUrl}/?broadcast=raider.hang`);
    await page.getByLabel("Raid target").selectOption("raided", { timeout: 30000 });
    const filter = page.getByLabel("Raid history filter");
    await filter.selectOption("*");
    await expect(page.getByLabel("Raid target").locator("option")).toHaveCount(1);
    await filter.selectOption("");
    await page.getByLabel("Raid target").selectOption("raided");
    const start = page.getByRole("button", { name: "Start 10-second raid" });
    await start.click();
    await page.getByRole("button", { name: "Cancel raid" }).click();
    await expect(start).toBeEnabled();
    await expect(viewer.locator("#status")).toHaveText(/s behind live/, { timeout: 20000 });
    await start.click();
    await expect(page.getByRole("timer")).toBeVisible();
    await openSection(page, "Live controls");
    await expect(page.getByText(/raid.out.*Raid to raided with 1 viewers/)).toBeVisible({
      timeout: 14000,
    });
    await openSection(page, "Raids and screening");
    await expect(viewer).toHaveURL(/broadcast=raided.hang/, { timeout: 5000 });
    await expect(
      target.getByText("Raid from raider with 1 viewers", { exact: true }),
    ).toBeVisible();
    await page.getByText("Raid log", { exact: true }).click();
    await page.getByLabel("Tags for raided").fill("music");
    await page.getByRole("button", { name: "Save raided" }).click();
    await filter.selectOption("tag:music");
    await expect(page.getByLabel("Raid target").locator("option[value=raided]")).toContainText(
      "last raid",
    );
  } finally {
    for (const child of publishers) child.kill("SIGKILL");
  }
});
