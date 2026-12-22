// The Live controls section's layouts (#773): Edit layout adds, removes, reorders and resizes
// panels by keyboard and by mouse, Cancel drops it all, and Save sends the whole document to the
// server, which is what another device reads back. The streamer is answered by the screenshot
// suite's fixtures, on top of this suite's.
import type { Page } from "@playwright/test";
import { signInAsStreamer } from "../e2e-visual/streamer.ts";
import { expect, test } from "./api.ts";

interface Doc {
  active: string;
  layouts: { id: string; name: string; base: string; panels: { id: string; width: number }[] }[];
}

/** The desk with a layout store that keeps what it is sent, and the documents it was sent. */
async function open(page: Page, stored: Doc = { active: "", layouts: [] }) {
  await signInAsStreamer(page);
  const puts: Doc[] = [];
  await page.route("**/api/desk/layouts", async (route) => {
    if (route.request().method() === "PUT") {
      stored = route.request().postDataJSON();
      puts.push(stored);
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: stored });
  });
  await page.goto("/desk#live");
  await expect(menu(page)).toBeEnabled();
  return puts;
}

const menu = (page: Page) => page.getByRole("combobox", { name: "Layout", exact: true });
const editor = (page: Page) => page.getByRole("form", { name: "Edit layout" });
const live = (page: Page) => page.locator('[data-section="live"]');
/** The panels' headings in the order they show. */
const headings = (page: Page) => live(page).locator(".desk-panel > * h2:first-of-type");
const width = (page: Page, name: string) => page.getByRole("slider", { name: `Width of ${name}` });

test("Cancel drops every change, and Save keeps the layout under its name", async ({ page }) => {
  const puts = await open(page);
  await expect(headings(page)).toHaveText([
    "Quick actions",
    "Stream details",
    "Mix commands",
    "Markers",
    "Activity",
    "Stage mix",
    "Local OBS",
  ]);

  await page.getByRole("button", { name: "Edit layout" }).click();
  await page.getByRole("button", { name: "Remove Markers" }).click();
  await page.getByRole("button", { name: "Move Activity earlier" }).click();
  await expect(headings(page)).toHaveCount(6);
  await editor(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(headings(page)).toHaveCount(7);
  await expect(page.getByRole("button", { name: "Remove Markers" })).toHaveCount(0);

  await page.getByRole("button", { name: "Edit layout" }).click();
  const name = page.getByLabel("Layout name");
  await expect(name).toHaveValue("My Standard");
  await name.fill("Late show");
  await page.getByRole("button", { name: "Remove Local OBS" }).click();
  await page.getByRole("button", { name: "Move Activity earlier" }).click();
  // Keyboard: the width handle is a slider.
  const details = width(page, "Stream details");
  await details.focus();
  await page.keyboard.press("ArrowRight");
  await expect(details).toHaveAttribute("aria-valuetext", "Three quarters");
  await page.keyboard.press("End");
  await expect(details).toHaveAttribute("aria-valuenow", "4");
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("combobox", { name: "Add a panel" }).selectOption({ label: "Local OBS" });
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await editor(page).getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.getByRole("status").filter({ hasText: "Saved Late show." })).toBeVisible();
  await expect(menu(page)).toHaveValue(puts[0].active);
  expect(puts).toHaveLength(1);
  expect(puts[0].layouts).toEqual([
    {
      id: puts[0].active,
      name: "Late show",
      base: "standard",
      panels: [
        { id: "quick-actions", width: 4 },
        { id: "stream-details", width: 3 },
        { id: "mix-commands", width: 2 },
        { id: "activity", width: 2 },
        { id: "markers", width: 2 },
        { id: "stage-mix", width: 2 },
        { id: "local-obs", width: 2 },
      ],
    },
  ]);
});

test("a layout saved on another device opens, resets and deletes", async ({ page }) => {
  const puts = await open(page, {
    active: "l-1",
    layouts: [
      {
        id: "l-1",
        name: "Late show",
        base: "moderation",
        panels: [
          { id: "activity", width: 4 },
          { id: "retired-panel", width: 2 },
          { id: "markers", width: 1 },
        ],
      },
    ],
  });
  // A panel this desk no longer has is left out.
  await expect(headings(page)).toHaveText(["Activity", "Markers"]);
  await expect(menu(page)).toHaveValue("l-1");

  await page.getByRole("button", { name: "Reset to Moderation" }).click();
  await expect(headings(page)).toHaveText(["Quick actions", "Activity", "Markers"]);
  expect(puts.at(-1)?.layouts[0].panels).toEqual([
    { id: "quick-actions", width: 4 },
    { id: "activity", width: 3 },
    { id: "markers", width: 1 },
  ]);

  await page.getByRole("button", { name: "Delete layout" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Deleted Late show." })).toBeVisible();
  expect(puts.at(-1)).toEqual({ active: "preset:standard", layouts: [] });
  await expect(headings(page)).toHaveCount(7);
});

test("a preset opens from the menu and is remembered", async ({ page }) => {
  const puts = await open(page);
  await menu(page).selectOption({ label: "Essentials" });
  await expect(headings(page)).toHaveText([
    "Quick actions",
    "Stream details",
    "Activity",
    "Markers",
  ]);
  await expect.poll(() => puts).toEqual([{ active: "preset:essentials", layouts: [] }]);
});

test("a panel's width can be dragged", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Edit layout" }).click();
  const handle = width(page, "Markers");
  await handle.scrollIntoViewIfNeeded();
  const desk = await live(page).locator(".desk-grid").boundingBox();
  const box = await handle.boundingBox();
  if (!desk || !box) throw new Error("no layout");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(desk.x + desk.width - 4, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute("aria-valuetext", "Full width");
});
