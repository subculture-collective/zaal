// The top bar's More menu, for the specs that change the theme or check its items (#381).
import { expect, type Locator, type Page } from "@playwright/test";

export const bar = (page: Page): Locator => page.locator(".shell-bar");

/** Opens the More menu and returns it, with focus on its first item. */
export async function openMore(page: Page): Promise<{ button: Locator; menu: Locator }> {
  const button = bar(page).getByRole("button", { name: "More", exact: true });
  await button.click();
  const menu = page.getByRole("menu", { name: "More" });
  await expect(menu).toBeVisible();
  return { button, menu };
}
