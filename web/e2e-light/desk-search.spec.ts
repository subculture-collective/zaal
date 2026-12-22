// The desk's search: the shortcut, the keyboard, and that every entry in desk-search.ts still
// finds its control, so a renamed label fails here and not in front of a streamer.
import { signInAsStreamer } from "../e2e-visual/streamer.ts";
import { settings } from "../src/desk-search.ts";
import { deskSections } from "../src/sections.ts";
import { expect, test } from "./api.ts";

/** The words that name the focused element: its label, its group's legend, or its own. */
const focusedWords = () => {
  const element = document.activeElement as HTMLInputElement;
  // With nothing focused the page itself is "active", and its text holds every label.
  if (element === document.body) return "";
  return [
    ...[...(element.labels ?? [])].map((label) => label.textContent),
    element.closest("fieldset")?.querySelector("legend")?.textContent,
    element.textContent,
  ]
    .join("\n")
    .trim();
};

test("Ctrl+/ reaches the search, which opens a setting with the keyboard", async ({ page }) => {
  await signInAsStreamer(page);
  await page.goto("/desk");
  const search = page.getByRole("combobox", { name: "Search the desk" });
  await expect(search).toBeVisible();
  await page.keyboard.press("Control+/");
  await expect(search).toBeFocused();

  await page.keyboard.type("zzzz");
  await expect(page.getByText("No setting or page matches “zzzz”.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("No setting or page matches")).toHaveCount(0);

  await search.fill("command");
  const options = page.getByRole("listbox", { name: "Settings and pages" }).getByRole("option");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/desk#chat$/);
  await expect(page.getByLabel("Command prefix")).toBeFocused();
});

test("every setting on the desk is found and takes the focus", async ({ page }) => {
  test.slow();
  await signInAsStreamer(page);
  await page.goto("/desk");
  const search = page.getByRole("combobox", { name: "Search the desk" });
  for (const { section, label, control = label } of settings) {
    await search.fill(label);
    const where = deskSections.find((s) => s.id === section)?.label;
    await page.getByRole("option", { name: new RegExp(`^${label} ?${where}$`) }).click();
    await expect(page).toHaveURL(new RegExp(`/desk#${section}$`));
    await expect
      .poll(() => page.evaluate(focusedWords), { message: `${section}: ${label}` })
      .toContain(control);
  }
});

test("slow opens the moderation settings at slow mode", async ({ page }) => {
  await signInAsStreamer(page);
  await page.goto("/desk");
  const search = page.getByRole("combobox", { name: "Search the desk" });
  await search.fill("slow");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/desk#mod-settings$/);
  // The card's advanced settings open for it.
  await expect(page.getByLabel(/^Slow mode, seconds/)).toBeFocused();
});
