// The sidebar of the account page and the producer desk (src/components/SectionLayout.tsx).
import type { Locator, Page } from "@playwright/test";

export const sectionNav = (page: Page): Locator =>
  page.getByRole("navigation", { name: /^(Account|Desk) sections$/ });

export const sectionLink = (page: Page, name: string): Locator =>
  sectionNav(page).getByRole("link", { name, exact: true });

export async function openSection(page: Page, name: string): Promise<void> {
  await sectionLink(page, name).click();
}
