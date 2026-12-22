import { expect, test } from "@playwright/test";
import { unique } from "./accounts.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

test("a public stream appears in the viewer's zone and can be cancelled", async ({
  page,
  browser,
}) => {
  const name = `soon_${unique()}`;
  await signUpStreamer(page, name);
  const url = `${control.webUrl}/@${name.toLowerCase()}`;
  await page.goto(url);
  await page.getByLabel("Start time (").fill("2035-07-10T13:00");
  await page.getByRole("button", { name: "Schedule stream" }).click();
  const cancel = page.getByRole("button", { name: "Cancel stream" });
  await expect(cancel).toBeVisible();
  const viewer = await browser.newPage({ timezoneId: "Asia/Tokyo", locale: "en-US" });
  await viewer.goto(url);
  const time = viewer.getByRole("region", { name: "Stream schedule" }).locator("time");
  await expect(time).toBeVisible();
  expect(
    await time.evaluate(
      (t) =>
        t.textContent ===
        new Date(t.getAttribute("datetime") ?? "").toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "long",
          timeZone: "Asia/Tokyo",
        }),
    ),
  ).toBeTruthy();
  // A break over that day hides the start from others and says why, until the owner ends it.
  await page.getByLabel("Break from").fill("2035-07-01");
  await page.getByLabel("Last day of break").fill("2035-07-20");
  await page.getByRole("button", { name: "Set break" }).click();
  await expect(page.getByText("(hidden during your break)")).toBeVisible();
  await viewer.reload();
  await expect(viewer.getByText("On a break from")).toBeVisible();
  await expect(time).toHaveCount(0);
  await page.getByRole("button", { name: "End break" }).click();
  await viewer.reload();
  await expect(time).toBeVisible();
  await cancel.click();
  await expect(cancel).toHaveCount(0);
  await viewer.close();
});
