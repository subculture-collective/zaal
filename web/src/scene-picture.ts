// The scenes and alerts drawn into a picture, for the Stage mix (mix-overlays.ts) and the browser
// stream (golive/pictures.ts). Sizes are those of a picture with a long side of 1280.

import { type Presentation, screens } from "./presentation-state.ts";

export type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Covers the picture with the scene's screen, if it has one. */
export function drawScene(ctx: Context, scene: Presentation, width = 1280, height = 720): void {
  if (!scene.screen) return;
  const middle = width / 2;
  const top = (height - 720) / 2;
  const most = width - 80;
  ctx.fillStyle = "#16243c";
  ctx.fillRect(0, 0, width, height);
  ctx.textAlign = "center";
  ctx.fillStyle = "white";
  ctx.font = "bold 58px system-ui";
  ctx.fillText(screens[scene.screen], middle, top + 225, most);
  ctx.font = "36px system-ui";
  ctx.fillText(scene.title ?? "", middle, top + 300, most);
  if (scene.until) {
    const seconds = Math.max(0, Math.ceil((Date.parse(scene.until) - Date.now()) / 1000));
    ctx.fillText(
      [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, "0")).join(":"),
      middle,
      top + 365,
    );
  }
  ctx.font = "26px system-ui";
  if (scene.next) ctx.fillText(`Up next · ${scene.next}`, middle, top + 450, most);
  if (scene.link) ctx.fillText(scene.link, middle, top + 500, most);
}

export interface AlertRow {
  label: string;
  /** Colours as #rrggbb. Empty or left out means the usual ones. */
  color?: string;
  background?: string;
}

/** Draws alerts below each other in the top right corner. */
export function drawAlerts(ctx: Context, rows: Iterable<AlertRow>, width = 1280): void {
  ctx.textAlign = "left";
  ctx.font = "bold 26px system-ui";
  let y = 25;
  for (const { label, color, background } of rows) {
    ctx.fillStyle = background || "#16243c";
    ctx.fillRect(width - 470, y, 450, 50);
    ctx.fillStyle = color || "white";
    ctx.fillText(label, width - 455, y + 34, 420);
    y += 56;
  }
}
