import { expect, test } from "@playwright/test";
import { signUp, unique } from "./accounts.ts";
import { control } from "./stack.ts";

test("a shared shelf is read-only and its independent copy sends approved links", async ({
  page,
  browser,
}) => {
  const desk = `${control.webUrl}/desk#shelves`;
  const reader = await browser.newPage();
  try {
    await signUp(page, `host_${unique()}`, "streamer");
    await page.goto(desk);
    const shelves = page.getByRole("region", { name: "Link shelves" });
    await shelves.getByLabel("New shelf name").fill("Friday show");
    await shelves.getByRole("button", { name: "Create shelf" }).click();
    for (const slug of ["first", "second"]) {
      await shelves.getByLabel("Link URL").fill(`https://example.invalid/${slug}`);
      await shelves.getByLabel("Segment").fill("Opening");
      await shelves.getByLabel("Notes").fill(`Introduce ${slug}`);
      await shelves.getByRole("button", { name: "Save link" }).click();
      await expect(shelves.getByText(`Introduce ${slug}`)).toBeVisible();
    }
    await shelves.getByRole("button", { name: "Create share link" }).click();
    const link = await shelves.getByLabel("Read-only share link").inputValue();
    await reader.goto(link);
    await expect(reader.getByRole("heading", { name: "Friday show" })).toBeVisible();
    await expect(reader.getByText("Introduce first")).toBeVisible();
    await expect(reader.getByRole("list", { name: "Saved links" }).getByRole("link")).toHaveCount(
      2,
    );
    await expect(
      reader.getByRole("button", { name: /Save link|Send .*deck|Remove link|Import a copy/ }),
    ).toHaveCount(0);
    const recipient = `copy_${unique()}`;
    await signUp(reader, recipient, "streamer");
    await reader.goto(link);
    await reader.getByRole("button", { name: "Import a copy" }).click();
    const copy = reader.getByRole("region", { name: "Link shelves" });
    const deck = reader.getByRole("region", { name: "Link deck" });
    await expect(copy.getByText("Introduce first")).toBeVisible();
    await expect(deck.getByText("No approved links yet.")).toBeVisible();
    await shelves.getByRole("button", { name: "Remove link" }).first().click();
    await expect(shelves.getByText("Introduce first")).toHaveCount(0);
    await shelves.getByRole("button", { name: "Stop sharing" }).click();
    await expect(shelves.getByRole("button", { name: "Create share link" })).toBeVisible();
    await page.goto(link);
    await expect(page.getByText("This share link is unavailable.")).toBeVisible();
    await reader.reload();
    await expect(copy.getByText("Introduce first")).toBeVisible();
    await copy.getByRole("button", { name: "Send all to deck" }).click();
    await expect(deck.getByRole("listitem")).toHaveCount(2);
    await expect(deck.getByRole("heading", { name: "Opening" })).toBeVisible();
    await deck.getByRole("button", { name: /\/first/ }).click();
    await expect(deck.getByText("Introduce first")).toBeVisible();
    await expect(copy.getByRole("listitem")).toHaveCount(2);
  } finally {
    await reader.close();
  }
});
