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
  const url = `${control.webUrl}/channel.html?name=${name.toLowerCase()}`;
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
  await cancel.click();
  await expect(cancel).toHaveCount(0);
  await viewer.close();
});
