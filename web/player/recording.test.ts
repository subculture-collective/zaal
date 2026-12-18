import assert from "node:assert/strict";
import { test } from "node:test";
import type Hls from "hls.js";
import { playRecording } from "./recording.ts";

function fixture(supported = false) {
  const calls: string[] = [];
  const video = Object.assign(new EventTarget(), {
    currentTime: 0,
    duration: 30,
    paused: true,
    muted: true,
    volume: 1,
    buffered: { length: 2, start: (i: number) => i * 10, end: (i: number) => i * 10 + 5 },
    canPlayType: () => "maybe",
    play: async () => {
      calls.push("play");
    },
    removeAttribute: () => calls.push("clear"),
    load: () => calls.push("load"),
    remove: () => calls.push("remove"),
  }) as unknown as HTMLVideoElement;
  let report: (event: string, data: { fatal: boolean }) => void;
  class FakeHls {
    static isSupported() {
      return supported;
    }
    static Events = { ERROR: "error" };
    on(event: string, listener: typeof report) {
      if (event === FakeHls.Events.ERROR) report = listener;
    }
    loadSource(url: string) {
      calls.push(url);
    }
    attachMedia() {
      calls.push("attach");
    }
    destroy() {
      calls.push("destroy");
    }
  }
  const playback = playRecording(
    { replaceChildren: () => {} } as unknown as HTMLElement,
    video,
    {
      playlist: "recording.m3u8",
      start: 12,
      sound: { muted: false, volume: 0.4 },
      onError: () => calls.push("error"),
      onSound: ({ volume }) => calls.push(`volume ${volume}`),
      onProgress: ({ position, bufferedEnd }) => calls.push(`${position}/${bufferedEnd}`),
    },
    async () => FakeHls as unknown as typeof Hls,
  );
  return { video, calls, playback, hlsError: (fatal: boolean) => report("error", { fatal }) };
}

test("native playback restores sound, seeks once and reports the range around the viewer", async () => {
  const { video, calls, playback } = fixture();
  await Promise.resolve();
  assert.equal(video.src, "recording.m3u8");
  assert.equal(video.muted, false);
  assert.equal(video.volume, 0.4);
  video.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(video.currentTime, 12);
  video.currentTime = 14;
  video.dispatchEvent(new Event("loadedmetadata"));
  video.dispatchEvent(new Event("timeupdate"));
  video.volume = 0.7;
  video.dispatchEvent(new Event("volumechange"));
  assert.deepEqual(calls, ["0/5", "play", "14/15", "volume 0.7"]);
  playback.close();
});

test("returning live cancels pending startup", async () => {
  const { playback, calls } = fixture(true);
  playback.close();
  await Promise.resolve();
  assert.deepEqual(calls, ["0/5", "clear", "load", "remove"]);
});

test("closing HLS releases it once and ignores late metadata, audio and progress", async () => {
  const { video, calls, playback } = fixture(true);
  await Promise.resolve();
  playback.close();
  playback.close();
  for (const type of ["loadedmetadata", "volumechange", "progress"])
    video.dispatchEvent(new Event(type));
  assert.equal(video.currentTime, 0);
  assert.deepEqual(calls, [
    "0/5",
    "recording.m3u8",
    "attach",
    "play",
    "destroy",
    "clear",
    "load",
    "remove",
  ]);
});

test("native media errors reach the queue only while the recording is active", async () => {
  const { video, calls, playback } = fixture();
  await Promise.resolve();
  video.dispatchEvent(new Event("error"));
  assert.equal(calls.at(-1), "error");
  playback.close();
  video.dispatchEvent(new Event("error"));
  assert.equal(calls.at(-1), "remove");
});

test("only fatal HLS errors tell the queue to skip a recording", async () => {
  const { calls, playback, hlsError } = fixture(true);
  await Promise.resolve();
  hlsError(false);
  assert.equal(calls.at(-1), "play");
  hlsError(true);
  assert.equal(calls.at(-1), "error");
  playback.close();
});
