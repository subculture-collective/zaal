import { expect, type Page } from "@playwright/test";

/** Waits until the watch page shows moving, coloured video of the given size. */
export async function expectPlaying(page: Page, width: number, height: number): Promise<void> {
  // The player's canvas is 16x9 until it takes the size of the decoded video.
  const canvas = page.locator("#player canvas");
  await expect(canvas).toHaveJSProperty("width", width, { timeout: 30_000 });
  await expect(canvas).toHaveJSProperty("height", height);

  // The test pictures are colourful and the page background is black.
  await expect.poll(() => colouredShare(page)).toBeGreaterThan(0.3);

  // The picture keeps changing, so this is playback and not one stuck frame.
  const first = await canvas.screenshot();
  await expect.poll(async () => first.equals(await canvas.screenshot())).toBe(false);
}

/** Share of the canvas pixels, as shown on screen, that are clearly not black. */
async function colouredShare(page: Page): Promise<number> {
  const png = await page.locator("#player canvas").screenshot();
  return page.evaluate(async (data) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
    const image = await createImageBitmap(blob);
    const surface = new OffscreenCanvas(image.width, image.height).getContext("2d");
    if (!surface) throw new Error("no 2d context");
    surface.drawImage(image, 0, 0);
    const { data: rgba } = surface.getImageData(0, 0, image.width, image.height);
    let coloured = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) > 64) coloured++;
    }
    return coloured / (rgba.length / 4);
  }, png.toString("base64"));
}

/** Check the frame's clipping as well as the viewport. A visible button can still be offscreen. */
export async function checkPhoneControls(page: Page) {
  const bar = page.getByRole("toolbar", { name: "Player controls" });
  await expect(bar.getByRole("button", { name: "Full screen" })).toBeInViewport({ ratio: 1 });
  // It appears once there is a video, right of Settings, and moves that: a tap aimed before then
  // lands on this one.
  await expect(bar.getByRole("button", { name: "Picture in picture" })).toBeVisible();
  await bar.getByRole("button", { name: "Settings", exact: true }).tap();
  const menu = bar.getByRole("group", { name: "Player settings" });
  await expect(page.locator(".player-frame")).not.toHaveAttribute("data-idle");
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByText("Quality", { exact: true })).toBeInViewport({ ratio: 1 });
  const keys = menu.getByRole("button", { name: /Keyboard shortcuts/ });
  await keys.scrollIntoViewIfNeeded();
  await expect(keys).toBeInViewport({ ratio: 1 });
  await bar.getByRole("button", { name: "Close settings" }).tap();
}
