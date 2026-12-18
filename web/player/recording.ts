import type Hls from "hls.js";
import { endAtLastFragments } from "./ending.ts";

interface Sound {
  muted: boolean;
  volume: number;
}
interface RecordingOptions {
  playlist: string;
  start: number | undefined;
  sound: Sound | null;
  onSound(sound: Sound): void;
  onError?(): void;
  onProgress(state: {
    paused: boolean;
    duration: number;
    position: number;
    bufferedEnd: number;
  }): void;
}

// Recordings follow the viewer's position, without the live engine's catch-up timer.
export function playRecording(
  container: HTMLElement,
  video: HTMLVideoElement,
  options: RecordingOptions,
  loadHls = async () => (await import("hls.js")).default,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let hls: Hls | undefined;
  video.muted = options.sound?.muted ?? true;
  video.volume = options.sound?.volume ?? 1;
  video.playsInline = true;
  video.preload = "auto";
  container.replaceChildren(video);
  video.addEventListener(
    "volumechange",
    () => options.onSound({ muted: video.muted, volume: video.volume }),
    { signal },
  );

  const refresh = () => {
    const { currentTime, buffered, duration, paused } = video;
    let bufferedEnd = duration || 0;
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= currentTime && currentTime <= buffered.end(i)) {
        bufferedEnd = buffered.end(i);
        break;
      }
    }
    options.onProgress({
      paused,
      duration: Number.isFinite(duration) ? duration : 0,
      position: currentTime,
      bufferedEnd,
    });
  };
  for (const event of ["play", "pause", "timeupdate", "durationchange", "progress"])
    video.addEventListener(event, refresh, { signal });
  refresh();

  void loadHls().then((HlsClass) => {
    if (signal.aborted) return;
    const { start, playlist } = options;
    if (start !== undefined)
      video.addEventListener(
        "loadedmetadata",
        () => {
          video.currentTime = start;
        },
        { once: true, signal },
      );
    if (HlsClass.isSupported()) {
      hls = new HlsClass();
      if (options.onError)
        hls.on(HlsClass.Events.ERROR, (_, data) => {
          if (data.fatal) options.onError?.();
        });
      endAtLastFragments(hls, HlsClass.Events, video, signal);
      hls.loadSource(playlist);
      hls.attachMedia(video);
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      if (options.onError) video.addEventListener("error", options.onError, { signal });
      video.src = playlist;
    } else {
      options.onError?.();
      return;
    }
    void video.play().catch(() => undefined);
  });
  return {
    close() {
      if (signal.aborted) return;
      controller.abort();
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
      video.remove();
    },
  };
}
