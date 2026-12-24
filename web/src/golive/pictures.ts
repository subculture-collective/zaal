// The pictures the encoder gets: the camera's, and black ones while the camera is off or gone.
//
// Turning the track off does not do it. Safari gives a page no frames of its tracks, so
// @moq/publish reads a copy of the camera's track in a worker, and a copy stays on when the track
// it was made of goes off.
//
// The encoder keeps this one source for the whole stream. It starts over with a new one, and then
// the picture leaves the catalog for a moment, which the packager and the recorder take for its end.

import { MediaClock, Signals, Video } from "@moq/publish";

export class Pictures {
  readonly source: Video.FrameSource;
  readonly #camera: Signals.Signal<Video.Source | undefined>;
  readonly #capture: Video.Capture;
  readonly #reading: Signals.Effect;
  #track: MediaStreamTrack;
  #out: ReadableStreamDefaultController<VideoFrame> | undefined;
  #size = { width: 0, height: 0 };
  #black: VideoFrame | undefined;

  constructor(camera: MediaStreamTrack) {
    this.#track = camera;
    this.#camera = new Signals.Signal<Video.Source | undefined>(camera as Video.StreamTrack);
    this.#capture = new Video.Capture({ source: this.#camera });
    const frames = new ReadableStream<VideoFrame>({
      start: (out) => {
        this.#out = out;
      },
    });
    this.source = { frames };
    this.#reading = new Signals.Effect((effect) => {
      const reader = effect.get(this.#capture.out.frames)?.subscribe(effect).getReader();
      if (!reader) return;
      effect.cleanup(() => void reader.cancel().catch(() => {}));
      effect.spawn(async () => {
        for (;;) {
          const { value } = await reader.read();
          if (!value) return;
          this.#pass(value);
        }
      });
    });
  }

  /** Whether the camera has given a picture. */
  get seen(): boolean {
    return this.#size.width > 0;
  }

  /** Goes on with another camera. */
  use(camera: MediaStreamTrack): void {
    this.#track = camera;
    this.#camera.set(camera as Video.StreamTrack);
  }

  /** The camera went and sends nothing more. The library repeats a last picture, so that is black. */
  lost(): void {
    if (this.seen) this.#send(this.#dark(MediaClock.now().asMicros()));
  }

  close(): void {
    this.#out = undefined;
    this.#reading.close();
    this.#capture.close();
    this.#black?.close();
    this.#black = undefined;
  }

  #pass(frame: VideoFrame): void {
    this.#size = { width: frame.codedWidth, height: frame.codedHeight };
    if (this.#track.enabled && this.#track.readyState === "live") {
      this.#send(frame);
      return;
    }
    this.#send(this.#dark(frame.timestamp));
    frame.close();
  }

  #send(frame: VideoFrame): void {
    // Nobody reads until the encoder is ready. Pictures from before that are not needed.
    if (this.#out?.desiredSize) this.#out.enqueue(frame);
    else frame.close();
  }

  #dark(timestamp: number): VideoFrame {
    const { width, height } = this.#size;
    if (this.#black?.codedWidth !== width || this.#black.codedHeight !== height) {
      this.#black?.close();
      this.#black = blackPicture(width, height);
    }
    return new VideoFrame(this.#black, { timestamp });
  }
}

function blackPicture(width: number, height: number): VideoFrame {
  const luma = width * height;
  const chroma = 2 * Math.ceil(width / 2) * Math.ceil(height / 2);
  const data = new Uint8Array(luma + chroma).fill(16, 0, luma).fill(128, luma);
  return new VideoFrame(data, {
    format: "I420",
    codedWidth: width,
    codedHeight: height,
    timestamp: 0,
  });
}
