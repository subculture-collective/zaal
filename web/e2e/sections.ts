// The sidebar of the account page and the producer desk (src/components/SectionLayout.tsx).
import { expect, type Locator, type Page } from "@playwright/test";

export const sectionNav = (page: Page): Locator =>
  page.getByRole("navigation", { name: /^(Account|Desk) sections$/ });

export const sectionLink = (page: Page, name: string): Locator =>
  sectionNav(page).getByRole("link", { name, exact: true });

// A channel's settings moved from the account page to the desk (#754).
const deskSettings = new Set(["Channel", "Chat", "Channel points", "Link deck"]);

/** Opens a section by its link. From the account page, a channel's settings open on the desk. */
export async function openSection(page: Page, name: string): Promise<void> {
  if (deskSettings.has(name) && new URL(page.url()).pathname === "/account") {
    await sectionLink(page, "Channel settings").click();
    await expect(page).toHaveURL(/\/desk#channel$/);
  }
  await sectionLink(page, name).click();
}
