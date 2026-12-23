// The LL-HLS engine, for the fallback tier. It loads hls.js
// only when a viewer needs it. See README.md.
import type Hls from "hls.js";
import { decodesAv1InHardware, playable } from "./av1.ts";
import { cdnFailed, type HlsAddress, HlsUrls, renewed, SILENT_MS } from "./hlsurl.ts";
import { HLS_HOLD, holdRate } from "./latency.ts";
import type { EngineFactory } from "./player.ts";
import { retryDelay } from "./renew.ts";
import { freeze } from "./still.ts";

const LATENCY_INTERVAL_MS = 500;
// Playback is sped up only with this much media buffered ahead, so catching up does not
// run the buffer dry.
const MIN_AHEAD_TO_SPEED_UP_S = 1;
// How far into the first buffered media playback begins. hls.js skips gaps this far too: browsers
// round the times.
const START_PAST_S = 0.05;
// A restarted packager has the playlist again within about 5 s. After that, ask less often.
const START_OVER_TRIES = 10;
const START_OVER_MS = 1_000;
const START_OVER_LATER_MS = 10_000;
// Tries this long after the last one are for another failure.
const START_OVER_FORGET_MS = 30_000;

export const hlsEngine: EngineFactory = (container, options, emit) => {
  const video = document.createElement("video");
  video.muted = options.muted;
  video.volume = options.volume;
  video.playsInline = true;
  video.style.cssText = "display: block; width: 100%; height: auto";
  container.append(video);

  let hls: Hls | undefined;
  let closed = false;
  let paused = false;
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;

  // The session endpoint may give a path of this site's own.
  const address = async (lost?: string): Promise<HlsAddress> => {
    const next = await options.hls(lost);
    return { ...next, url: new URL(next.url, location.href).href };
  };

  // The browser's own player keeps the address it was given, so a new token means loading the
  // stream again, a short stall each time. Only old iPhones play this way: hls.js runs wherever
  // there is a Media Source.
  const playNatively = ({ url, renewAt }: HlsAddress) => {
    video.src = url;
    if (!paused) play();
    if (renewAt === undefined) return;
    let failures = 0;
    const reload = async () => {
      const next = await address().catch(() => undefined);
      if (closed) return;
      if (next && renewed(next)) playNatively(next);
      else reloadTimer = setTimeout(reload, retryDelay(++failures));
    };
    reloadTimer = setTimeout(reload, renewAt - Date.now());
  };

  let played = false;
  // The last picture, kept up while the element has none.
  let still: HTMLCanvasElement | undefined;
  const hold = () => {
    if (still || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    still = freeze(video);
    // Without a picture an element takes another shape.
    video.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
  };

  video.addEventListener("playing", () => {
    played = true;
    still?.remove();
    still = undefined;
    video.style.aspectRatio = "";
    options.playback("playing");
  });
  video.addEventListener("waiting", () => options.playback("stalled"));

  const play = () => {
    video.play().catch((error: unknown) => {
      // Browsers refuse sound before the viewer has interacted with the page, and then
      // refuse to play at all. Play without it; the next setAudio after a click brings it.
      if (closed || paused || video.muted || (error as Error).name !== "NotAllowedError") return;
      video.muted = true;
      play();
    });
  };

  // hls.js forgets the rendition when it loads the stream again.
  let pinned: string | undefined;
  const pin = () => {
    if (!hls || pinned === undefined) return;
    const level = hls.levels.findIndex((level, index) => (level.name || String(index)) === pinned);
    if (level >= 0) hls.currentLevel = level;
  };

  const start = async () => {
    // Asked now, so that the answer is there by the time hls.js is.
    const answer = decodesAv1InHardware("mse");
    let first: HlsAddress;
    let Hls: typeof import("hls.js").default;
    try {
      first = await address();
      Hls = (await import("hls.js")).default;
    } catch (error) {
      const message = `no LL-HLS: ${error instanceof Error ? error.message : String(error)}`;
      if (!closed) emit("error", { code: "connection", message, fatal: true });
      return;
    }
    if (closed) return;
    if (!Hls.isSupported()) {
      // Safari plays HLS itself.
      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        playNatively(first);
      } else {
        emit("error", {
          code: "unsupported",
          message: "this browser cannot play HLS",
          fatal: true,
        });
      }
      return;
    }
    const av1 = await answer;
    if (closed) return;
    // The player holds the target itself (see the latency timer), so hls.js's own rate
    // control, which only speeds up, stays off. hls.js starts and resumes at the target, and
    // does not raise it after a stall.
    const urls = new HlsUrls(first, address, () => {
      if (closed || !hls) return;
      // Goes on from where the picture is. Without a playlist yet there is nothing to go on with.
      if (hls.levels.length === 0) return hls.loadSource(first.url);
      hls.stopLoad();
      hls.startLoad();
    });
    hls = new Hls({
      ...((first.renewAt !== undefined || urls.canLeave) && {
        xhrSetup: async (xhr: XMLHttpRequest, url: string) => {
          xhr.open("GET", await urls.current(url), true);
          if (urls.canLeave) watch(xhr, urls);
        },
      }),
      lowLatencyMode: true,
      liveSyncDuration: HLS_HOLD.targetMs / 1000,
      liveSyncOnStallIncrease: 0,
      maxLiveSyncPlaybackRate: 1,
    });
    hls.on(Hls.Events.LEVEL_SWITCHED, (_, { level }) => {
      const rung = hls?.levels[level];
      if (!rung) return;
      emit("rung", {
        id: rung.name || String(level),
        width: rung.width || undefined,
        height: rung.height || undefined,
        bitrate: rung.bitrate || undefined,
      });
    });
    // hls.js gave up. A restarted packager is one reason: its playlists are gone for some
    // seconds, and then have other segments under numbers that hls.js knows. So hls.js loads the
    // stream again once the playlist answers. Until then it plays what it has buffered.
    let startingOver = false;
    let tries = 0;
    let startedOverAt = 0;
    const startOver = () => {
      if (startingOver) return;
      startingOver = true;
      if (Date.now() - startedOverAt > START_OVER_FORGET_MS) tries = 0;
      const wait = tries++ < START_OVER_TRIES ? START_OVER_MS : START_OVER_LATER_MS;
      // Not every viewer at once.
      reloadTimer = setTimeout(
        async () => {
          const there = await answers(urls, first.url);
          if (closed || !hls) return;
          startingOver = false;
          startedOverAt = Date.now();
          if (!there) return startOver();
          hold();
          if (played && !paused) options.playback("stalled");
          hls.loadSource(first.url);
          if (!paused) play();
        },
        wait * (0.75 + Math.random() / 2),
      );
    };
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (hls) chooseCodec(hls, av1);
      pin();
      emit(
        "rungs",
        hls?.levels.map((level, index) => ({
          id: level.name || String(index),
          width: level.width || undefined,
          height: level.height || undefined,
          bitrate: level.bitrate || undefined,
        })) ?? [],
      );
    });
    // The playlist of a packager that just started has little media. hls.js may begin before all
    // of it, and then waits there without loading more.
    hls.on(Hls.Events.FRAG_BUFFERED, () => {
      if (played && !still) return;
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return;
      const { buffered } = video;
      if (buffered.length === 0 || buffered.start(0) <= video.currentTime) return;
      video.currentTime = buffered.start(0) + START_PAST_S;
    });
    hls.on(Hls.Events.ERROR, (_, data) => {
      // hls.js gives up on a CDN before the player does.
      const leaves =
        urls.canLeave &&
        data.type === Hls.ErrorTypes.NETWORK_ERROR &&
        // This one came with an answer.
        data.details !== Hls.ErrorDetails.LEVEL_PARSING_ERROR &&
        cdnFailed(data.response?.code ?? 0);
      const gaveUp = data.fatal && !leaves;
      // Fatal without a picture yet, so that MoQ goes on if it is what plays.
      emit("error", {
        code: "connection",
        message: `LL-HLS: ${data.details}`,
        fatal: gaveUp && !played,
      });
      if (gaveUp && !closed) startOver();
    });
    hls.loadSource(first.url);
    hls.attachMedia(video);
    if (!paused) play();
  };
  void start();

  // hls.js measures how far playback trails the newest media the playlist lists. The rate
  // moves that toward the target, by at most 5%.
  const latencyTimer = setInterval(() => {
    if (!hls || video.paused || hls.latency <= 0) return;
    const ms = hls.latency * 1000;
    // hls.js can track the playlist edge before the browser has a picture.
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      emit("latency", { ms: Math.round(ms), targetMs: HLS_HOLD.targetMs });
    }
    let rate = holdRate(ms, HLS_HOLD);
    if (rate > 1 && bufferedAhead(video) < MIN_AHEAD_TO_SPEED_UP_S) rate = 1;
    if (video.playbackRate !== rate) video.playbackRate = rate;
  }, LATENCY_INTERVAL_MS);

  return {
    tier: "fallback",
    setPaused: (value) => {
      paused = value;
      if (value) {
        video.pause();
        return;
      }
      // Resume at the live edge, not where the picture stopped.
      const edge = hls?.liveSyncPosition;
      if (edge) video.currentTime = edge;
      play();
    },
    setAudio: (muted, volume) => {
      // Unmuting before the viewer has interacted with the page would stop the video.
      video.muted = muted || navigator.userActivation?.hasBeenActive === false;
      video.volume = volume;
    },
    setRung: (rung) => {
      pinned = rung?.id;
      if (rung) pin();
      else if (hls) hls.currentLevel = -1;
    },
    setPlaybackRate: (rate) => {
      video.playbackRate = rate;
    },
    // The playlist dates each segment with its capture time (services/packager).
    wallClock: () => hls?.playingDate?.getTime(),
    close: () => {
      closed = true;
      clearInterval(latencyTimer);
      clearTimeout(reloadTimer);
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
      video.remove();
      still?.remove();
    },
  };
};

/** Whether the playlist first loaded from `url` is there now. */
async function answers(urls: HlsUrls, url: string): Promise<boolean> {
  try {
    const { ok, status } = await fetch(await urls.current(url), {
      cache: "no-store",
      signal: AbortSignal.timeout(SILENT_MS),
    });
    if (cdnFailed(status)) urls.failed();
    else urls.answered();
    return ok;
  } catch {
    urls.failed();
    return false;
  }
}

/** Tells `urls` what becomes of a request that is about to be sent. */
function watch(xhr: XMLHttpRequest, urls: HlsUrls): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    clearTimeout(timer);
    const since = Date.now();
    timer = setTimeout(() => urls.failed(since), SILENT_MS);
  };
  xhr.addEventListener("loadstart", wait);
  xhr.addEventListener("progress", () => {
    if (cdnFailed(xhr.status)) return;
    urls.answered();
    wait();
  });
  xhr.addEventListener("load", () => {
    if (cdnFailed(xhr.status)) urls.failed();
    else urls.answered();
  });
  xhr.addEventListener("error", () => urls.failed());
  // Also after hls.js gave up the request itself.
  xhr.addEventListener("loadend", () => clearTimeout(timer));
}

/** Leaves `hls` the renditions this browser should play, before it loads one. */
function chooseCodec(hls: Hls, av1: boolean) {
  const kept = playable(
    hls.levels,
    // The packager serves the source under this name.
    ({ videoCodec, height, uri }) => ({
      codec: videoCodec ?? "",
      height,
      source: uri.includes("/source/"),
    }),
    av1,
  );
  for (let i = hls.levels.length - 1; i >= 0; i--) {
    if (!kept.includes(hls.levels[i])) hls.removeLevel(i);
  }
  // hls.js never moves between codecs by itself, which would keep a viewer of the AV1 rungs
  // from the source above them. Browsers that play both can switch, so it is told they match.
  const [{ codecSet }] = hls.levels;
  for (const level of hls.levels) (level as { codecSet: string }).codecSet = codecSet;
}

/** Seconds of media buffered past the playback position. */
function bufferedAhead(video: HTMLVideoElement): number {
  const { buffered, currentTime } = video;
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime && currentTime <= buffered.end(i)) {
      return buffered.end(i) - currentTime;
    }
  }
  return 0;
}
