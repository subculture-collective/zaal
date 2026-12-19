// What the operating system's media controls and a headset get from the player, through the Media
// Session API: what plays, and play, pause and, in a recording, seeking. Every bind returns a
// function that takes it all back, so a player that is gone never answers. Nothing here needs
// React or a browser, so it runs under `node --test`; components/watch/useMediaSession.ts uses it.
import type { Recording } from "./past.ts";
import { SEEK_SECONDS } from "./player-keys.ts";
import { isFinished, PAST_TITLE } from "./watch-info.ts";

export type Session = Pick<MediaSession, "metadata" | "playbackState" | "setActionHandler"> &
  Partial<Pick<MediaSession, "setPositionState">>;

export interface About {
  title: string;
  artist: string;
  artwork: string | undefined;
}

/**
 * What the channel shows everyone: a finished recording's own title and poster, otherwise the
 * stream's title and the channel's avatar. Only an image from this site, at `origin`, is passed
 * on; the system would fetch a pasted address elsewhere, which then learns someone is watching.
 */
export function mediaAbout(
  channel: string,
  info: { title: string; avatar_url: string } | undefined,
  recording: Recording | null,
  origin: string,
): About {
  const past = isFinished(recording) ? recording : undefined;
  const artwork = [past?.poster, info?.avatar_url]
    .map((url) => (url && URL.canParse(url, origin) ? new URL(url, origin) : undefined))
    .find((url) => url?.origin === origin)?.href;
  return {
    title: past ? past.title?.trim() || PAST_TITLE : info?.title.trim() || "Live on Zaal",
    artist: channel,
    artwork,
  };
}

export function showMetadata(
  session: Session,
  { title, artist, artwork }: About,
  Metadata: typeof MediaMetadata | undefined = globalThis.MediaMetadata,
): () => void {
  if (!Metadata) return () => {};
  session.metadata = new Metadata({
    title,
    artist,
    album: "Zaal",
    artwork: artwork ? [{ src: artwork }] : [],
  });
  return () => {
    session.metadata = null;
  };
}

/** A live stream plays and pauses; it offers no seeking. */
export function bindLive(
  session: Session,
  player: { play(): void; pause(): void },
  paused: boolean,
  changed: () => void,
): () => void {
  const release = handle(session, {
    play: () => {
      player.play();
      changed();
    },
    pause: () => {
      player.pause();
      changed();
    },
  });
  session.playbackState = paused ? "paused" : "playing";
  // Says that it is live, so the system draws no scrubber over the LL-HLS video's short window.
  setPosition(session, { duration: Number.POSITIVE_INFINITY });
  return () => {
    release();
    setPosition(session);
    session.playbackState = "none";
  };
}

/**
 * A recording, or the live one rewound, in `video`. `recorded` is its length in seconds as the
 * server lists it, for while the video does not know its own.
 */
export function bindRecording(
  session: Session,
  video: HTMLVideoElement,
  recorded: number,
): () => void {
  const length = () =>
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration : recorded;
  const within = (seconds: number) => Math.min(length(), Math.max(0, seconds));
  const seek = (seconds: number) => {
    if (length() > 0 && Number.isFinite(seconds)) video.currentTime = within(seconds);
  };
  const release = handle(session, {
    play: () => void video.play().catch(() => undefined),
    pause: () => video.pause(),
    seekbackward: ({ seekOffset }) => seek(video.currentTime - (seekOffset ?? SEEK_SECONDS)),
    seekforward: ({ seekOffset }) => seek(video.currentTime + (seekOffset ?? SEEK_SECONDS)),
    seekto: ({ seekTime }) => {
      if (seekTime !== undefined) seek(seekTime);
    },
  });
  const report = () => {
    session.playbackState = video.paused ? "paused" : "playing";
    setPosition(
      session,
      length() > 0
        ? {
            duration: length(),
            position: within(video.currentTime),
            playbackRate: video.playbackRate,
          }
        : undefined,
    );
  };
  const events = ["play", "pause", "timeupdate", "durationchange", "ratechange", "seeked"];
  for (const event of events) video.addEventListener(event, report);
  report();
  return () => {
    for (const event of events) video.removeEventListener(event, report);
    release();
    setPosition(session);
    session.playbackState = "none";
  };
}

/** Sets the handlers this browser takes; it throws for an action it does not know. */
function handle(
  session: Session,
  handlers: Partial<Record<MediaSessionAction, MediaSessionActionHandler>>,
): () => void {
  const set = (action: string, handler: MediaSessionActionHandler | null) => {
    try {
      session.setActionHandler(action as MediaSessionAction, handler);
    } catch {
      // The page's own controls still do it.
    }
  };
  for (const [action, handler] of Object.entries(handlers)) set(action, handler);
  return () => {
    for (const action of Object.keys(handlers)) set(action, null);
  };
}

/** Sets where playback is, or with nothing clears it. Older browsers cannot do either. */
function setPosition(session: Session, state?: MediaPositionState): void {
  try {
    session.setPositionState?.(state);
  } catch {
    // Such as a rate of zero; the system then shows no position.
  }
}
