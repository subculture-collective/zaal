import { expect, test } from "@playwright/test";
import { unique } from "./accounts.ts";
import { openSection } from "./sections.ts";
import { control } from "./stack.ts";
import { signUpStreamer } from "./streamer.ts";

test("a credential-free bookmark opens a private confirmation for deck and shelf adds", async ({
  page,
  context,
}) => {
  const owner = `host_${unique()}`;
  await signUpStreamer(page, owner);
  await openSection(page, "Link deck");
  const settings = page.getByRole("region", { name: "Quick add" });
  await settings.getByRole("button", { name: "Create quick-add token" }).click();
  const token = settings.getByLabel("Quick-add token", { exact: true });
  await expect(token).toBeVisible();
  expect((await token.inputValue()).startsWith("zq_")).toBe(true);
  const bookmark = await settings
    .getByRole("link", { name: "Add to Zaal" })
    .evaluate((link: HTMLAnchorElement) => link.href);
  expect(bookmark.startsWith("javascript:") && !bookmark.includes("zq_")).toBe(true);
  await page.reload();
  await expect(settings.getByRole("button", { name: "Revoke quick-add token" })).toBeVisible();
  await expect(token).toHaveCount(0);

  const shelves = `${control.webUrl}/api/channels/${owner}/shelves`;
  const { id } = await (await page.request.post(shelves, { data: { name: "Friday" } })).json();
  const source = await context.newPage();
  const address = "https://article.invalid/news?a=1&b=2";
  await source.route("https://article.invalid/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "Article" }),
  );
  await source.goto(`${address}#private`);
  let adds = 0;
  let leaked = false;
  context.on("request", (request) => {
    if (request.url().endsWith("/quick-add/add")) adds++;
    if (/zq_|article\.invalid/.test(request.url() + (request.headers().referer ?? "")))
      leaked = true;
  });
  async function open() {
    const opened = context.waitForEvent("page");
    await source.evaluate((href) => {
      location.href = href;
    }, bookmark);
    const tab = await opened;
    await expect(tab.getByLabel("Page address")).toHaveValue(address);
    await expect(tab).toHaveURL(`${control.accountUrl}?quick-add`);
    expect(
      await tab.evaluate(
        () => window.opener === null && !document.referrer && !document.cookie.includes("zq_"),
      ),
    ).toBe(true);
    return tab;
  }
  const deck = await open();
  expect(adds).toBe(0);
  await deck.getByRole("button", { name: "Add link" }).click();
  await expect(deck.getByText(/Added to deck/)).toBeVisible();
  await deck.close();
  const shelf = await open();
  await shelf.getByLabel("Destination").selectOption({ label: "Shelf · Friday" });
  await shelf.getByRole("button", { name: "Add link" }).click();
  await expect(shelf.getByText(/Saved to shelf/)).toBeVisible();
  expect((await (await page.request.get(`${shelves}/${id}`)).json()).items[0].url).toBe(address);
  await shelf.close();
  const stale = await open();
  await settings.getByRole("button", { name: "Revoke quick-add token" }).click();
  await expect(settings.getByRole("button", { name: "Create quick-add token" })).toBeVisible();
  await stale.getByRole("button", { name: "Add link" }).click();
  await expect(stale.getByRole("alert")).toContainText("Set up quick add");
  expect(leaked).toBe(false);
});
