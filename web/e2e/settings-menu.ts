// The chat settings menu, which lists groups and opens each in place of the list.
import { expect, type Locator, type Page } from "@playwright/test";

/** Opens the menu from the chat header's button, at its list of groups. */
export async function openSettings(page: Page | Locator): Promise<Locator> {
  await page.getByRole("button", { name: "Chat settings" }).click();
  const menu = page.getByRole("dialog", { name: "Chat settings" });
  await expect(menu).toBeVisible();
  return menu;
}

/** Opens a group from the list; its back button has the focus. */
export async function openGroup(menu: Locator, group: string): Promise<void> {
  await menu.getByRole("button", { name: new RegExp(`^${group}\\b`) }).click();
  await expect(menu.getByRole("heading", { name: group, exact: true })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Back to chat settings" })).toBeFocused();
}

/** Goes back to the list of groups, and expects the focus on the row it came from. */
export async function closeGroup(menu: Locator, group: string): Promise<void> {
  await menu.getByRole("button", { name: "Back to chat settings" }).click();
  await expect(menu.getByRole("button", { name: new RegExp(`^${group}\\b`) })).toBeFocused();
}
