// The sidebar of the account page and the producer desk (src/components/SectionLayout.tsx).
import { expect, type Locator, type Page } from "@playwright/test";

export const sectionNav = (page: Page): Locator =>
  page.getByRole("navigation", { name: /^(Account|Desk) sections$/ });

export const sectionLink = (page: Page, name: string): Locator =>
  sectionNav(page).getByRole("link", { name, exact: true });

// A channel's settings moved from the account page to the desk (#754).
const deskSettings = new Set(["Channel", "Chat", "Channel points", "Link deck", "Roles"]);

/** Opens a section by its link. From the account page, a channel's settings open on the desk. */
export async function openSection(page: Page, name: string): Promise<void> {
  if (deskSettings.has(name) && new URL(page.url()).pathname === "/account") {
    await sectionLink(page, "Channel settings").click();
    await expect(page).toHaveURL(/\/desk#channel$/);
  }
  await sectionLink(page, name).click();
}

/** Gives a chat role in the desk's roles table, from the account page or any desk section. */
export async function addRole(
  page: Page,
  name: string,
  role: "Moderator" | "VIP",
): Promise<Locator> {
  await openSection(page, "Roles");
  await page.getByRole("button", { name: "Add role" }).click();
  const form = page.getByRole("form", { name: "Add a role" });
  await form.getByLabel("Account name").fill(name);
  await form.getByLabel("Role").selectOption({ label: role });
  await form.getByRole("button", { name: "Add", exact: true }).click();
  const remove = page.getByRole("button", { name: `Remove ${name} as ${role}` });
  await expect(remove).toBeVisible();
  return remove;
}
