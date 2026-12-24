// The pictures the encoder gets: the camera's, or one made of a shared screen, the camera, the
// scene and what the streamer lays over it (overlays.ts).
//
// The picture keeps one size for the whole stream, and the encoder one source. A bigger picture may
// be a new track, and a new source leaves the catalog for a moment. The packager and the recorder
// take either for the end of the stream.
//
// A new picture from the camera or the screen makes the next one of the stream, so it goes on in a
// hidden tab, where timers and animation frames do not run. That is where the desk is while the
// streamer shows another window.

import { MediaClock, Signals, Video } from "@moq/publish";
import { fit, type Tile } from "../mix-layout.ts";
import type { Presentation } from "../presentation-state.ts";
import { type Context, drawScene } from "../scene-picture.ts";
import { pictureSize, type Quality } from "./quality.ts";

/** What is drawn over the picture. The sizes are of a picture with a long side of 1280. */
export interface Overlay {
  draw(ctx: Context, width: number, height: number): void;
  close(): void;
}

/** What the stream shows besides the camera and the screen. */
export interface Layers {
  scene(): Presentation;
  overlays(): Overlay[];
}

export class Pictures {
  readonly source: Video.FrameSource;
  readonly #layers: Layers;
  readonly #height: number;
  /** How far apart the pictures are at least, in microseconds: two sources give twice as many. */
  readonly #gap: number;
  readonly #camera = new Feed(({ timestamp }) => {
    this.#ahead = timestamp - MediaClock.now().asMicros();
    this.#next(timestamp);
  });
  readonly #screen = new Feed(() => this.#next(this.#now()));
  #track: MediaStreamTrack;
  #out: ReadableStreamDefaultController<VideoFrame> | undefined;
  /** Made with the camera's first picture, which says whether the camera is held upright. */
  #canvas: OffscreenCanvas | undefined;
  #sent = Number.NEGATIVE_INFINITY;
  /** How far the camera's times are ahead of the clock. Each source has its own such error, and with
   * the screen's times too, the camera's pictures would seem late and be left out. */
  #ahead = 0;
  #preview: HTMLCanvasElement | undefined;

  constructor(camera: MediaStreamTrack, { height, fps }: Quality, layers: Layers) {
    this.#layers = layers;
    this.#height = height;
    this.#gap = 600_000 / fps;
    const frames = new ReadableStream<VideoFrame>({
      start: (out) => {
        this.#out = out;
      },
    });
    this.source = { frames };
    this.#track = camera;
    this.#camera.use(camera);
  }

  /** Whether the camera has given a picture. */
  get seen(): boolean {
    return this.#canvas !== undefined;
  }

  /** Goes on with another camera, or with none. */
  camera(track?: MediaStreamTrack): void {
    if (track) this.#track = track;
    this.#camera.use(track);
    if (!track) this.#replace();
  }

  /** Shows a screen or a window, or no longer. */
  screen(track?: MediaStreamTrack): void {
    this.#screen.use(track);
    if (!track) this.#replace();
  }

  /** Draws what is sent on this canvas too. */
  show(preview?: HTMLCanvasElement): void {
    this.#preview = preview;
  }

  /** Makes a picture if neither the camera nor the screen has given one lately. */
  refresh(): void {
    const now = this.#now();
    if (now - this.#sent > 500_000) this.#next(now);
  }

  close(): void {
    this.#out = undefined;
    this.#camera.close();
    this.#screen.close();
  }

  /** Sends a picture now: the library repeats the last one, which still has what is gone. */
  #replace(): void {
    this.#sent = Number.NEGATIVE_INFINITY;
    this.refresh();
  }

  /** The time of a picture made now, in the camera's times. */
  #now(): number {
    return Math.round(MediaClock.now().asMicros() + this.#ahead);
  }

  #next(timestamp: number): void {
    const camera = this.#camera.size;
    if (!this.#canvas && camera) {
      const { width, height } = pictureSize(this.#height, camera.width < camera.height);
      this.#canvas = new OffscreenCanvas(width, height);
    }
    // Nobody reads until the encoder is ready. Pictures from before that are not needed.
    if (!this.#canvas || !this.#out?.desiredSize || timestamp - this.#sent < this.#gap) return;
    this.#sent = timestamp;
    const frame = new VideoFrame(this.#compose(this.#canvas), { timestamp });
    if (this.#preview && !document.hidden) draw(this.#preview, frame);
    this.#out.enqueue(frame);
  }

  #compose(canvas: OffscreenCanvas): VideoFrame | OffscreenCanvas {
    const { width, height } = canvas;
    const scene = this.#layers.scene();
    const overlays = this.#layers.overlays();
    const screen = this.#screen.frame;
    // Turning the track off is not enough. Safari gives a page no frames of its tracks, so
    // @moq/publish reads a copy of the camera's in a worker, and a copy stays on.
    const camera = this.#track.enabled ? this.#camera : undefined;
    if (!scene.screen && !screen && !overlays.length && camera?.fills(width, height))
      return camera.frame as VideoFrame;

    const ctx = canvas.getContext("2d", { alpha: false }) as OffscreenCanvasRenderingContext2D;
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, width, height);
    if (!scene.screen) {
      const whole = { x: 0, y: 0, width, height };
      const corner = {
        x: width * 0.76,
        y: height * 0.76,
        width: width * 0.22,
        height: height * 0.22,
      };
      if (screen) this.#screen.draw(ctx, whole);
      camera?.draw(ctx, screen ? corner : whole);
    }
    const unit = Math.max(width, height) / 1280;
    ctx.save();
    ctx.scale(unit, unit);
    drawScene(ctx, scene, width / unit, height / unit);
    for (const overlay of overlays) overlay.draw(ctx, width / unit, height / unit);
    ctx.restore();
    return canvas;
  }
}

/** The newest picture of a camera or a shared screen. */
class Feed {
  frame: VideoFrame | undefined;
  readonly #track = new Signals.Signal<Video.Source | undefined>(undefined);
  readonly #capture = new Video.Capture({ source: this.#track });
  readonly #reading: Signals.Effect;

  constructor(arrived: (frame: VideoFrame) => void) {
    this.#reading = new Signals.Effect((effect) => {
      const reader = effect.get(this.#capture.out.frames)?.subscribe(effect).getReader();
      if (!reader) return;
      effect.cleanup(() => void reader.cancel().catch(() => {}));
      effect.spawn(async () => {
        for (;;) {
          const { value } = await reader.read();
          if (!value) return;
          // A last one may come after the track is gone.
          if (!this.#track.peek()) return value.close();
          this.#hold(value);
          arrived(value);
        }
      });
    });
  }

  use(track?: MediaStreamTrack): void {
    this.#hold();
    this.#track.set(track as Video.StreamTrack | undefined);
  }

  /** The picture's size the right way up. The frames themselves do not know how they are turned. */
  get size(): { width: number; height: number } | undefined {
    if (!this.frame) return undefined;
    const { displayWidth: width, displayHeight: height } = this.frame;
    return this.#turn % 180 ? { width: height, height: width } : { width, height };
  }

  /** Whether the frame can go out as it is. */
  fills(width: number, height: number): boolean {
    return !this.#turn && this.size?.width === width && this.size.height === height;
  }

  draw(ctx: OffscreenCanvasRenderingContext2D, tile: Tile): void {
    if (!this.frame || !this.size) return;
    const { x, y, width, height } = fit(this.size.width, this.size.height, tile);
    const [w, h] = this.#turn % 180 ? [height, width] : [width, height];
    ctx.save();
    ctx.translate(x + width / 2, y + height / 2);
    ctx.rotate((this.#turn * Math.PI) / 180);
    ctx.drawImage(this.frame, -w / 2, -h / 2, w, h);
    ctx.restore();
  }

  close(): void {
    this.#reading.close();
    this.#capture.close();
    this.#hold();
  }

  /** Clockwise, in degrees. */
  get #turn(): number {
    return this.#capture.out.rotation.peek();
  }

  #hold(frame?: VideoFrame): void {
    this.frame?.close();
    this.frame = frame;
  }
}

function draw(canvas: HTMLCanvasElement, frame: VideoFrame): void {
  const { displayWidth, displayHeight } = frame;
  const scale = 640 / Math.max(displayWidth, displayHeight);
  const width = Math.round(displayWidth * scale);
  const height = Math.round(displayHeight * scale);
  // Setting a size clears the canvas.
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  canvas.getContext("2d")?.drawImage(frame, 0, 0, width, height);
}
