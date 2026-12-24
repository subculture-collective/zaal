// What a browser stream sends: the quality the streamer picks, the plain words beside each choice,
// and the lower steps the stream takes by itself when the connection cannot carry the pick
// (uplink.ts). No DOM here, so node:test covers it.

export interface Quality {
  height: number;
  fps: number;
  /** The video's bitrate cap, in kilobits a second. The sound comes on top (AUDIO_KBPS). */
  kbps: number;
}

export const HEIGHTS = [1080, 720, 480] as const;
export const RATES = [30, 60] as const;
export const AUDIO_KBPS = 128;

export const DEFAULT_QUALITY: Quality = { height: 720, fps: 30, kbps: 2500 };

/** The bitrate that suits a size and a frame rate: enough for a talking person or a slow game. */
const USUAL: Record<number, { 30: number; 60: number }> = {
  1080: { 30: 4500, 60: 6000 },
  720: { 30: 2500, 60: 4000 },
  480: { 30: 1200, 60: 1800 },
};

export function usualBitrate(height: number, fps: number): number {
  const usual = USUAL[height] ?? USUAL[720];
  return fps > 30 ? usual[60] : usual[30];
}

/** The bitrates to choose from at a size: the usual one, and one below and one above it. */
export function bitrates(height: number, fps: number): number[] {
  const usual = usualBitrate(height, fps);
  return [usual * 0.6, usual, usual * 1.4].map((kbps) => Math.round(kbps / 100) * 100);
}

/** The upload speed a quality asks for, in Mbit/s: the stream, and a third to spare. */
export function uploadNeeded({ kbps }: Quality): number {
  return Math.ceil((((kbps + AUDIO_KBPS) * 4) / 3 / 1000) * 2) / 2;
}

/** What a choice means for the streamer and the viewers. */
export function qualityHint(quality: Quality): string {
  const { height, fps } = quality;
  const picture =
    height >= 1080
      ? "The sharpest picture. It needs a fast computer and a camera that gives 1080p."
      : height >= 720
        ? "A clear picture that most computers and home connections can send."
        : "A softer picture for a slow connection or an older computer.";
  const motion = fps > 30 ? " 60 fps is smoother for games and doubles the work." : "";
  return `${picture}${motion} It needs about ${uploadNeeded(quality)} Mbit/s of upload.`;
}

/** The width of a 16:9 picture this high, which the encoder's pixel limit comes from. */
export function widthOf(height: number): number {
  return Math.round((height * 16) / 9);
}

/**
 * The size of the stream's picture at a height, which it keeps for the whole stream. A camera held
 * upright gives an upright picture. The encoder takes widths in steps of 16.
 */
export function pictureSize(height: number, upright: boolean): { width: number; height: number } {
  const width = Math.floor(widthOf(height) / 16) * 16;
  return upright ? { width: height, height: width } : { width, height };
}

/**
 * The qualities to fall back to, from the pick down to the least worth sending. Each asks for less
 * than the one before, first at the same size. The frame rate stays: the encoder may write it into
 * its codec string, and a new one is a new track, which the packager and the recorder start over.
 */
export function steps(pick: Quality): Quality[] {
  const all = [pick, { ...pick, kbps: Math.round(pick.kbps * 0.7) }];
  for (const [height, usual] of [
    [720, 2500],
    [480, 1200],
    [480, 800],
    [360, 600],
  ]) {
    if (height >= pick.height) continue;
    const last = all[all.length - 1];
    all.push({ height, fps: pick.fps, kbps: Math.min(usual, Math.round(last.kbps * 0.7)) });
  }
  return all;
}

/** A quality as the page names it, such as "720p, 60 fps". */
export function qualityName({ height, fps }: Quality): string {
  return `${height}p, ${fps} fps`;
}

/** What the browser does to the microphone's sound. */
export interface Sound {
  noiseSuppression: boolean;
  echoCancellation: boolean;
}

export interface Choices {
  quality: Quality;
  sound: Sound;
}

const KEY = "zaal-golive";

/** What was picked last time in this browser, as far as it is still one of the choices. */
export function rememberedChoices(storage: Pick<Storage, "getItem"> = localStorage): Choices {
  let saved: { quality?: Partial<Quality>; sound?: Partial<Sound> } | null = null;
  try {
    saved = JSON.parse(storage.getItem(KEY) ?? "null");
  } catch {
    // Nothing readable was kept.
  }
  const { height = 0, fps = 0, kbps = 0 } = saved?.quality ?? {};
  const offered =
    HEIGHTS.some((h) => h === height) &&
    RATES.some((r) => r === fps) &&
    bitrates(height, fps).includes(kbps);
  return {
    quality: offered ? { height, fps, kbps } : DEFAULT_QUALITY,
    sound: {
      noiseSuppression: saved?.sound?.noiseSuppression !== false,
      echoCancellation: saved?.sound?.echoCancellation !== false,
    },
  };
}

export function rememberChoices(
  choices: Choices,
  storage: Pick<Storage, "setItem"> = localStorage,
): void {
  try {
    storage.setItem(KEY, JSON.stringify(choices));
  } catch {
    // Kept for this page only.
  }
}
