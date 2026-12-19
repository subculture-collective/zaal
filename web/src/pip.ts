// Native picture in picture for the player (#731), apart from the page's own miniature player.
// The recording and LL-HLS tiers float their <video>. The live MoQ tier draws into a canvas,
// which no browser can float, so its frames are passed through a video made for the purpose.
// pipWay has no DOM, so it runs under `node --test`; components/player/usePictureInPicture.ts
// connects the rest to the player.

/** The standard API, or WebKit's presentation mode where Safari has only that. */
export type PipWay = "standard" | "webkit";

/** The parts of the picture on screen that decide whether it can float. */
export interface Picture {
  tagName: string;
  /** A video's: what it has loaded, and whether there is a picture in it. */
  readyState?: number;
  videoWidth?: number;
  disablePictureInPicture?: boolean;
  requestPictureInPicture?: unknown;
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: unknown;
  /** A canvas's. */
  width?: number;
  captureStream?: unknown;
}

// The live engine's canvas is 16 by 9 until its first picture sizes it (player/moq.ts).
const EMPTY_CANVAS_WIDTH = 16;

/** How this browser can float this picture now; undefined when it cannot. */
export function pipWay(
  { pictureInPictureEnabled }: { pictureInPictureEnabled?: boolean },
  picture: Picture | undefined,
): PipWay | undefined {
  if (!picture) return undefined;
  if (picture.tagName === "CANVAS") {
    const drawn = (picture.width ?? 0) > EMPTY_CANVAS_WIDTH;
    return drawn && pictureInPictureEnabled && picture.captureStream ? "standard" : undefined;
  }
  // A video floats only once it knows it has a picture, so not while loading or for sound alone.
  if (picture.disablePictureInPicture || !picture.readyState || !picture.videoWidth) {
    return undefined;
  }
  if (pictureInPictureEnabled && picture.requestPictureInPicture) return "standard";
  if (
    picture.webkitSetPresentationMode &&
    picture.webkitSupportsPresentationMode?.("picture-in-picture")
  ) {
    return "webkit";
  }
  return undefined;
}

const REFUSED = "Your browser did not allow picture in picture.";

export interface PipHost {
  /** Whether to offer the control, and whether a picture from this player is floating. */
  state: (available: boolean, active: boolean) => void;
  refused: (message: string) => void;
  /** The canvas is floating, or no longer is: it must go on being drawn while it floats. */
  keepDrawing: (keep: boolean) => void;
  /** The browser closed the window of this on-screen video, and may have paused it too. */
  closed: (video: HTMLVideoElement) => void;
}

interface Float {
  /** The element on screen that the window shows. */
  source: Element;
  /** The video in the window: the source itself, or the one a canvas is passed through. */
  video: WebKitVideo;
  way: PipWay;
  /** The window is open; false while the browser is still being asked. */
  open: boolean;
  /** Stops listening, and drops what was made for this float. */
  release: () => void;
}

type WebKitVideo = HTMLVideoElement & {
  webkitSetPresentationMode?: (mode: string) => void;
  webkitPresentationMode?: string;
};

// WebKit's presentation mode says nothing when it refuses, so it is given this long to open.
const WEBKIT_WAIT_MS = 1_000;

/**
 * Floats what `container` shows. `frame` holds the video made for a canvas. The window is left
 * as soon as the picture it shows is no longer the one on screen, and by `close`.
 */
export function pictureInPicture(container: HTMLElement, frame: HTMLElement, host: PipHost) {
  let floating: Float | undefined;
  const listeners = new AbortController();
  const { signal } = listeners;

  const sync = () => {
    const picture = onScreen(container);
    if (floating && floating.source !== picture) leave();
    host.state(
      floating !== undefined || pipWay(document, picture) !== undefined,
      floating?.open === true,
    );
  };

  /** Asks the browser to close the window; its leave event follows. */
  const exit = ({ video, way, open }: Float) => {
    if (way === "webkit") {
      video.webkitSetPresentationMode?.("inline");
      return Promise.resolve();
    }
    const element = document.pictureInPictureElement;
    // A browser may stop naming a video that has left the page while its window is still up.
    if (element === video || (open && !element)) return document.exitPictureInPicture();
    return Promise.resolve();
  };

  /** Drops the float at once, for a change of picture or the player closing. */
  const leave = () => {
    const float = floating;
    if (!float) return;
    floating = undefined;
    void exit(float).catch(() => undefined);
    float.release();
  };

  const follow = (source: Element, video: WebKitVideo, way: PipWay, drop?: () => void) => {
    const events = new AbortController();
    const float: Float = {
      source,
      video,
      way,
      open: false,
      release: () => {
        events.abort();
        drop?.();
      },
    };
    const opened = () => {
      float.open = true;
      sync();
    };
    // The browser closed the window: its button, another video taking it, or `exit`.
    const closed = () => {
      if (floating !== float) return;
      floating = undefined;
      float.release();
      sync();
      if (source === video) host.closed(video);
    };
    const options = { signal: events.signal };
    if (way === "webkit") {
      video.addEventListener(
        "webkitpresentationmodechanged",
        () => (video.webkitPresentationMode === "picture-in-picture" ? opened() : closed()),
        options,
      );
    } else {
      video.addEventListener("enterpictureinpicture", opened, options);
      video.addEventListener("leavepictureinpicture", closed, options);
    }
    floating = float;
    return float;
  };

  const enter = async () => {
    const picture = onScreen(container);
    const way = pipWay(document, picture);
    if (!picture || !way) return;
    let float: Float | undefined;
    try {
      if (picture instanceof HTMLCanvasElement) {
        const stream = picture.captureStream();
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        video.className = "player-pip-source";
        video.setAttribute("aria-hidden", "true");
        frame.append(video);
        float = follow(picture, video, way, () => {
          for (const track of stream.getTracks()) track.stop();
          video.srcObject = null;
          video.remove();
          host.keepDrawing(false);
        });
        host.keepDrawing(true);
        const playing = video.play();
        repaint(picture);
        await playing;
        await video.requestPictureInPicture();
      } else {
        const video = picture as WebKitVideo;
        float = follow(picture, video, way);
        if (way === "webkit") {
          video.webkitSetPresentationMode?.("picture-in-picture");
          setTimeout(() => {
            if (floating !== float || float?.open) return;
            leave();
            sync();
            host.refused(REFUSED);
          }, WEBKIT_WAIT_MS);
          return;
        }
        await video.requestPictureInPicture();
      }
    } catch {
      // A request given up on, by a second press or a change of picture, says nothing.
      if (floating !== float) return;
      leave();
      sync();
      host.refused(REFUSED);
      return;
    }
    if (floating !== float) {
      // Given up on while the browser was opening it.
      if (document.pictureInPictureElement === float.video) {
        void document.exitPictureInPicture().catch(() => undefined);
      }
      return;
    }
    float.open = true;
    sync();
  };

  // The browser's own control can float a video without asking the page. Each API says so with
  // its own event; Safari sends both.
  const adopt = (event: Event) => {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement) || floating?.video === video) return;
    if (!container.contains(video)) return;
    const way = event.type === "enterpictureinpicture" ? "standard" : "webkit";
    if (
      way === "webkit" &&
      (video as WebKitVideo).webkitPresentationMode !== "picture-in-picture"
    ) {
      return;
    }
    leave();
    follow(video, video, way).open = true;
    sync();
  };
  for (const event of ["enterpictureinpicture", "webkitpresentationmodechanged"]) {
    frame.addEventListener(event, adopt, { capture: true, signal });
  }
  // The picture changes with the tier, a rewind or a recording, and is ready some time after.
  const changes = new MutationObserver(sync);
  changes.observe(container, {
    subtree: true,
    childList: true,
    attributeFilter: ["style", "width"],
  });
  for (const event of ["loadedmetadata", "resize", "emptied"]) {
    container.addEventListener(event, sync, { capture: true, signal });
  }
  sync();

  return {
    toggle() {
      const float = floating;
      if (!float) {
        void enter();
      } else if (!float.open) {
        // A second press gives up on a request the browser has not answered.
        leave();
        sync();
      } else {
        void exit(float).catch(() => host.refused("Your browser did not close the window."));
      }
    },
    close() {
      listeners.abort();
      changes.disconnect();
      leave();
    },
  };
}

/** The video or canvas being watched. Engines started behind it sit in invisible layers. */
function onScreen(container: HTMLElement): HTMLVideoElement | HTMLCanvasElement | undefined {
  return [
    ...container.querySelectorAll<HTMLVideoElement | HTMLCanvasElement>("video, canvas"),
  ].find((element) => {
    for (let at = element.parentElement; at && at !== container; at = at.parentElement) {
      if (getComputedStyle(at).opacity === "0") return false;
    }
    return true;
  });
}

/**
 * Writes one pixel back unchanged. A capture has no frame until its canvas is painted again,
 * which a paused stream never does, and the request would wait for ever.
 */
function repaint(canvas: HTMLCanvasElement): void {
  const context = canvas.getContext("2d");
  context?.putImageData(context.getImageData(0, 0, 1, 1), 0, 0);
}
