import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bindLive,
  bindRecording,
  mediaAbout,
  type Session,
  showMetadata,
} from "./media-session.ts";
import type { Recording } from "./past.ts";

/** A mediaSession that keeps what it is given; `without` names the actions it refuses. */
function fakeSession(without: string[] = []) {
  const handlers = new Map<string, MediaSessionActionHandler>();
  const session = {
    metadata: null as MediaMetadata | null,
    playbackState: "none" as MediaSessionPlaybackState,
    position: undefined as MediaPositionState | undefined,
    handlers,
    setActionHandler(action: string, handler: MediaSessionActionHandler | null) {
      if (without.includes(action)) throw new TypeError(`no ${action}`);
      if (handler) handlers.set(action, handler);
      else handlers.delete(action);
    },
    setPositionState(state?: MediaPositionState) {
      session.position = state;
    },
    press(action: MediaSessionAction, details: Partial<MediaSessionActionDetails> = {}) {
      handlers.get(action)?.({ action, ...details });
    },
  };
  return session satisfies Session;
}

class FakeVideo extends EventTarget {
  currentTime = 0;
  paused = true;
  playbackRate = 1;
  duration: number;
  constructor(duration: number) {
    super();
    this.duration = duration;
  }
  async play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
}

const asVideo = (video: FakeVideo) => video as unknown as HTMLVideoElement;

test("a live stream plays and pauses, and offers no seeking", () => {
  const session = fakeSession();
  const calls: string[] = [];
  const release = bindLive(
    session,
    { play: () => calls.push("play"), pause: () => calls.push("pause") },
    false,
    () => calls.push("changed"),
  );
  assert.deepEqual([...session.handlers.keys()], ["play", "pause"]);
  assert.equal(session.playbackState, "playing");
  assert.equal(session.position?.duration, Number.POSITIVE_INFINITY);
  session.press("pause");
  session.press("play");
  assert.deepEqual(calls, ["pause", "changed", "play", "changed"]);

  release();
  assert.equal(session.handlers.size, 0);
  assert.equal(session.playbackState, "none");
  assert.equal(session.position, undefined);
});

test("a recording seeks only within its bounds", () => {
  const session = fakeSession();
  const video = new FakeVideo(100);
  bindRecording(session, asVideo(video), 90);
  assert.equal(session.playbackState, "paused");

  session.press("seekbackward");
  assert.equal(video.currentTime, 0);
  session.press("seekforward");
  assert.equal(video.currentTime, 10);
  session.press("seekforward", { seekOffset: 500 });
  assert.equal(video.currentTime, 100);
  session.press("seekto", { seekTime: -5 });
  assert.equal(video.currentTime, 0);
  session.press("seekto", { seekTime: 42 });
  session.press("seekto", { seekTime: Number.NaN });
  session.press("seekto");
  assert.equal(video.currentTime, 42);

  session.press("play");
  assert.equal(session.playbackState, "playing");
  assert.deepEqual(session.position, { duration: 100, position: 42, playbackRate: 1 });
  // A position past the end, as a growing recording can report, is kept inside it.
  video.currentTime = 101;
  video.dispatchEvent(new Event("timeupdate"));
  assert.equal(session.position?.position, 100);
  session.press("pause");
  assert.equal(session.playbackState, "paused");
});

test("until the video knows its length, the listed one bounds it; with neither, no position", () => {
  const session = fakeSession();
  const video = new FakeVideo(Number.NaN);
  bindRecording(session, asVideo(video), 90)();
  bindRecording(session, asVideo(video), 90);
  assert.equal(session.position?.duration, 90);
  session.press("seekto", { seekTime: 200 });
  assert.equal(video.currentTime, 90);
  video.duration = Number.POSITIVE_INFINITY;
  video.dispatchEvent(new Event("durationchange"));
  assert.equal(session.position?.duration, 90);

  const unknown = fakeSession();
  const other = new FakeVideo(Number.NaN);
  bindRecording(unknown, asVideo(other), 0);
  unknown.press("seekforward");
  assert.equal(other.currentTime, 0);
  assert.equal(unknown.position, undefined);
});

test("a released recording stops reporting and answering", () => {
  const session = fakeSession();
  const video = new FakeVideo(100);
  bindRecording(session, asVideo(video), 100)();
  assert.equal(session.handlers.size, 0);
  video.paused = false;
  video.dispatchEvent(new Event("play"));
  assert.equal(session.playbackState, "none");
  assert.equal(session.position, undefined);
});

test("an action or position the browser refuses leaves the rest working", () => {
  const session = fakeSession(["seekto", "seekbackward"]);
  session.setPositionState = () => {
    throw new TypeError("no");
  };
  const video = new FakeVideo(100);
  const release = bindRecording(session, asVideo(video), 100);
  assert.deepEqual([...session.handlers.keys()], ["play", "pause", "seekforward"]);
  session.press("seekforward");
  assert.equal(video.currentTime, 10);
  release();
  assert.equal(session.handlers.size, 0);

  // No setPositionState at all.
  const older = { ...fakeSession(), setPositionState: undefined };
  bindRecording(older, asVideo(video), 100)();
});

test("metadata is set and taken back, and left alone without MediaMetadata", () => {
  const session = fakeSession();
  const about = { title: "Raid night", artist: "alice", artwork: "https://zaal.test/a.webp" };
  class Metadata {
    constructor(init: MediaMetadataInit) {
      Object.assign(this, init);
    }
  }
  const release = showMetadata(session, about, Metadata as unknown as typeof MediaMetadata);
  assert.deepEqual(
    { ...session.metadata },
    { title: "Raid night", artist: "alice", album: "Zaal", artwork: [{ src: about.artwork }] },
  );
  release();
  assert.equal(session.metadata, null);

  showMetadata(session, about, undefined)();
  assert.equal(session.metadata, null);
});

test("what is shown is the channel's public title and an image from this site", () => {
  const origin = "https://zaal.test";
  const info = { title: "Raid night", avatar_url: "/api/avatars/alice/a.webp" };
  assert.deepEqual(mediaAbout("alice", info, null, origin), {
    title: "Raid night",
    artist: "alice",
    artwork: `${origin}/api/avatars/alice/a.webp`,
  });
  assert.deepEqual(mediaAbout("alice", undefined, null, origin), {
    title: "Live on Zaal",
    artist: "alice",
    artwork: undefined,
  });
  // A pasted address elsewhere is not handed to the system.
  for (const avatar_url of [
    "https://elsewhere.test/a.png",
    "//elsewhere.test/a.png",
    "https://",
    "",
  ]) {
    assert.equal(mediaAbout("alice", { title: "", avatar_url }, null, origin).artwork, undefined);
  }

  // A finished recording keeps its own title and poster; the growing one is the live stream.
  const recording: Recording = {
    id: "r1",
    started_at: null,
    duration_ms: 1000,
    playlist: "/p.m3u8",
    poster: "/api/vods/alice.hang/r1/poster.jpg",
    title: "Last week",
  };
  assert.deepEqual(mediaAbout("alice", info, recording, origin), {
    title: "Last week",
    artist: "alice",
    artwork: `${origin}/api/vods/alice.hang/r1/poster.jpg`,
  });
  assert.equal(mediaAbout("alice", info, { ...recording, live: true }, origin).title, "Raid night");
});
