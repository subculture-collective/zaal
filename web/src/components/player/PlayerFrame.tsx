// The picture with its control bar over it, as on a video site: the bar fades out while the
// stream plays and the pointer rests, clicking the picture pauses or plays, and the keyboard
// drives it. The keys are the table in player-keys.ts, which the Keyboard shortcuts dialog
// (ShortcutsDialog.tsx; the ? key or the settings menu) lists too. Over the seek bar a mouse
// shows the time under the pointer (SeekLabel.tsx).
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Player } from "../../../player/index.ts";
import { playRecording } from "../../../player/recording.ts";
import { formatDuration, type Recording } from "../../past.ts";
import {
  offeredKeys,
  type Place,
  type PlayerAction,
  playerAction,
  SEEK_SECONDS,
} from "../../player-keys.ts";
import { getCaptions, getQuality, rungFor } from "../../preferences.ts";
import { seekTime } from "../../seek-label.ts";
import { type ClipBar, ClipControl } from "./ClipControl.tsx";
import { SeekLabel, useSeekLabel } from "./SeekLabel.tsx";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import type { PlayerStatus } from "./usePlayerStatus.ts";

/** How long the pointer rests before the bar fades out. */
const IDLE_MS = 3_000;
const VOLUME_STEP = 0.05;

interface Props {
  player: Player | null;
  status: PlayerStatus;
  /** Where the player draws its picture. */
  container: RefObject<HTMLDivElement | null>;
  /** Called after a control changes the player, so the page shows the new state. */
  changed: () => void;
  /** Theater mode: the button and the t key call `onTheater`, if given. */
  theater?: boolean;
  onTheater?: () => void;
  /** The Clip control in the bar, and Alt+X; left out where the page cannot clip. */
  clip?: ClipBar;
  recording?: Recording;
  liveRecording?: Recording;
  rewindPosition?: number;
  onRewind?: (position: number) => void;
  onLive?: () => void;
  onMedia?: (video: HTMLVideoElement | null) => void;
  onStats?: (open: boolean) => void;
}

export function PlayerFrame({
  player,
  status,
  container,
  changed,
  theater,
  onTheater,
  clip,
  recording,
  liveRecording,
  rewindPosition,
  onRewind,
  onLive,
  onMedia,
  onStats,
}: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const keysDialog = useRef<HTMLDialogElement>(null);
  const keysOpener = useRef<HTMLElement | null>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [idle, setIdle] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [pip, setPip] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [mediaPaused, setMediaPaused] = useState(true);
  // A recording the browser cannot decode, or that stopped loading, would otherwise be a black box.
  const [unplayable, setUnplayable] = useState(false);
  const [duration, setMediaDuration] = useState(0);
  const [mediaPosition, setMediaPosition] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [settings, setSettings] = useState(false);
  const [stats, setStats] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [pinnedRung, setPinnedRung] = useState<string | undefined>();
  const seekLabel = useSeekLabel(frame);
  const lastTouch = useRef<{ at: number; x: number } | undefined>(undefined);
  const touchShown = useRef(false);
  const recordingPlaylist = recording?.playlist;
  const fallbackDuration = (recording?.duration_ms ?? 0) / 1000;
  const mediaDuration = duration || fallbackDuration;
  const recordingVideo = useRef<HTMLVideoElement | null>(null);
  const sound = useRef<{ muted: boolean; volume: number } | null>(null);

  useEffect(() => {
    if (!player || recordingPlaylist || !sound.current) return;
    player.volume = sound.current.volume;
    player.muted = sound.current.muted;
    changed();
  }, [player, recordingPlaylist, changed]);

  // The viewer's starting quality (#264) is applied once per player, when its rungs are known;
  // a choice made in the settings menu afterwards stands.
  const qualityFor = useRef<Player | null>(null);
  useEffect(() => {
    if (!player || qualityFor.current === player || status.rungs.length === 0) return;
    qualityFor.current = player;
    const rung = rungFor(status.rungs, getQuality());
    if (!rung) return;
    setPinnedRung(rung.id);
    player.setRung(rung);
  }, [player, status.rungs]);

  // Captions the viewer asked for (#264) are shown on any video that has a caption track.
  useEffect(() => {
    const element = container.current;
    if (!element || !getCaptions()) return;
    const show = () => {
      for (const video of element.querySelectorAll("video")) {
        for (const track of video.textTracks) {
          if (track.kind === "captions" || track.kind === "subtitles") track.mode = "showing";
        }
      }
    };
    show();
    const watch = new MutationObserver(show);
    watch.observe(element, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [container]);

  useEffect(() => {
    if (!recordingPlaylist) return;
    const element = container.current;
    if (!element) return;
    const video = document.createElement("video");
    recordingVideo.current = video;
    setUnplayable(false);
    const playback = playRecording(element, video, {
      playlist: recordingPlaylist,
      start: rewindPosition,
      sound: sound.current,
      onSound(next) {
        sound.current = next;
        changed();
      },
      onError: () => setUnplayable(true),
      onProgress(state) {
        setMediaPaused(state.paused);
        setMediaDuration(state.duration);
        setMediaPosition(state.position);
        setBufferedEnd(state.bufferedEnd);
        changed();
      },
    });
    onMedia?.(video);
    return () => {
      playback.close();
      recordingVideo.current = null;
      onMedia?.(null);
    };
  }, [recordingPlaylist, rewindPosition, container, changed, onMedia]);

  const wake = useCallback(() => {
    setIdle(false);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setIdle(true), IDLE_MS);
  }, []);
  useEffect(() => {
    wake();
    return () => clearTimeout(timer.current);
  }, [wake]);

  const togglePlay = useCallback(() => {
    // Only a recording is a video to drive; a live MoQ picture is a canvas, recorded or not.
    if (recording) {
      const video = container.current?.querySelector("video");
      if (!video) return;
      if (video.paused) void video.play();
      else video.pause();
      changed();
      return;
    }
    if (!player) return;
    if (player.paused) player.play();
    else player.pause();
    changed();
  }, [player, changed, recording, container]);
  const audioTarget = useCallback(
    () => (recordingPlaylist ? recordingVideo.current : player),
    [recordingPlaylist, player],
  );
  const toggleMute = useCallback(() => {
    const audio = audioTarget();
    if (!audio) return;
    audio.muted = !audio.muted;
    sound.current = { muted: audio.muted, volume: audio.volume };
    changed();
  }, [audioTarget, changed]);
  const setVolume = useCallback(
    (volume: number) => {
      const audio = audioTarget();
      if (!audio) return;
      audio.volume = Math.min(1, Math.max(0, Math.round(volume * 100) / 100));
      // Turning the sound up is a request to hear it.
      if (audio.volume > 0 && audio.muted) audio.muted = false;
      sound.current = { muted: audio.muted, volume: audio.volume };
      changed();
    },
    [audioTarget, changed],
  );
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void frame.current?.requestFullscreen().catch(() => undefined);
  }, []);
  const togglePip = useCallback(() => {
    if (!container.current) return;
    void pictureInPicture(container.current, setPip).catch(() => setPip(false));
  }, [container]);

  useEffect(() => {
    const change = () => setFullscreen(document.fullscreenElement === frame.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  // Opens the Keyboard shortcuts dialog and remembers where the focus goes back to when it closes:
  // `from`, or the element that had the focus. With the focus on the page itself, as after a click
  // on the picture, it goes back there, and the player's keys work as before.
  const openKeys = useCallback((from?: HTMLElement | null) => {
    const dialog = keysDialog.current;
    if (!dialog || dialog.open) return;
    const active = document.activeElement;
    keysOpener.current =
      from ?? (active instanceof HTMLElement && active !== document.body ? active : null);
    setSettings(false);
    dialog.showModal();
  }, []);
  const closedKeys = useCallback(() => {
    const opener = keysOpener.current;
    keysOpener.current = null;
    if (opener?.isConnected) {
      opener.focus();
      return;
    }
    // A closed dialog keeps the focus until the browser next lays out; leave it now.
    const active = document.activeElement;
    if (active instanceof HTMLElement && keysDialog.current?.contains(active)) active.blur();
  }, []);

  // Escape closes the settings and returns to their button, as it does for the other menus.
  useEffect(() => {
    if (!settings) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setSettings(false);
      settingsButton.current?.focus();
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [settings]);

  const clipReady = clip?.signedIn === true;
  const onClip = clip?.onClip;
  const canClip = clip !== undefined;
  const canSeek = Boolean(recording || liveRecording);
  const canTheater = onTheater !== undefined;
  const offer = useMemo(
    () => ({
      pip: document.pictureInPictureEnabled,
      theater: canTheater,
      seek: canSeek,
      clip: canClip,
    }),
    [canTheater, canSeek, canClip],
  );
  const shortcuts = useMemo(() => offeredKeys(offer), [offer]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      // The dialog has the keys while it is open, even if the focus has slipped out of it.
      if (keysDialog.current?.open) return;
      // A background player must not steal keys from the current page.
      if (
        frame.current?.closest("[data-minimized]") &&
        !frame.current.contains(document.activeElement)
      )
        return;
      const action = playerAction(event, placeOf(event.target), offer);
      if (!action) return;
      event.preventDefault();
      // Alt+X clips, when signed in; signed out it does nothing, as the key is not a way to sign in.
      if (action === "clip") {
        if (clipReady && !event.repeat) onClip?.();
        return;
      }
      const seek = (seconds: number) => {
        if (!recording && liveRecording) {
          const edge = liveRecording.duration_ms / 1000;
          const target = Math.min(edge, Math.max(0, (rewindPosition ?? edge) + seconds));
          if (target >= edge - 1) onLive?.();
          else onRewind?.(target);
          return;
        }
        seekMedia(container, seconds);
      };
      const run: Record<Exclude<PlayerAction, "clip">, () => void> = {
        play: togglePlay,
        mute: toggleMute,
        fullscreen: toggleFullscreen,
        pip: togglePip,
        theater: () => onTheater?.(),
        volumeUp: () => setVolume((audioTarget()?.volume ?? 1) + VOLUME_STEP),
        volumeDown: () => setVolume((audioTarget()?.volume ?? 1) - VOLUME_STEP),
        back: () => seek(-SEEK_SECONDS),
        forward: () => seek(SEEK_SECONDS),
        help: () => openKeys(),
      };
      run[action]();
      wake();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [
    togglePlay,
    toggleMute,
    toggleFullscreen,
    togglePip,
    setVolume,
    openKeys,
    audioTarget,
    wake,
    offer,
    onTheater,
    recording,
    liveRecording,
    rewindPosition,
    onRewind,
    onLive,
    container,
    clipReady,
    onClip,
  ]);

  const paused = recording ? mediaPaused : status.paused;
  const hidden = idle && !paused && !settings;
  const { muted, volume: level } = recording ? (sound.current ?? status) : status;
  const volume = muted ? 0 : level;
  const live = !status.paused && status.tier !== undefined;
  const seekEnd = recording ? mediaDuration : (liveRecording?.duration_ms ?? 0) / 1000;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only shows the bar; the bar's controls do the work
    <div
      ref={frame}
      className="player-frame"
      data-idle={hidden || undefined}
      onPointerMove={wake}
      onPointerLeave={(event) => {
        // A finger lifting off the screen also leaves; a tap shows the bar, so it stays.
        if (event.pointerType !== "touch") setIdle(true);
      }}
      onFocus={wake}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the bar's Play button and the k key do the same for keyboards */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: as above */}
      <div
        id="player"
        ref={container}
        className="player"
        onClick={(event) => {
          if (!matchMedia("(pointer: coarse)").matches) togglePlay();
          else event.preventDefault();
        }}
        onDoubleClick={toggleFullscreen}
        onPointerUp={(event) => {
          if (event.pointerType !== "touch") return;
          const now = performance.now();
          const previous = lastTouch.current;
          const rect = frame.current?.getBoundingClientRect();
          if (previous && now - previous.at < 300 && Math.abs(previous.x - event.clientX) < 120) {
            lastTouch.current = undefined;
            if (event.clientX < (rect?.left ?? 0) + (rect?.width ?? 0) / 2) {
              if (!recording && liveRecording) {
                const edge = liveRecording.duration_ms / 1000;
                onRewind?.(Math.max(0, (rewindPosition ?? edge) - 10));
              } else {
                seekMedia(container, -10);
              }
            } else if (!recording && liveRecording) {
              onRewind?.(
                Math.min(
                  liveRecording.duration_ms / 1000,
                  (rewindPosition ?? liveRecording.duration_ms / 1000) + 10,
                ),
              );
            } else {
              seekMedia(container, 10);
            }
            touchShown.current = true;
            wake();
            return;
          }
          lastTouch.current = { at: now, x: event.clientX };
          if (touchShown.current) {
            touchShown.current = false;
            setIdle(true);
          } else {
            touchShown.current = true;
            setIdle(false);
          }
          clearTimeout(timer.current);
        }}
      />
      {unplayable && recordingPlaylist && (
        <p className="player-problem" role="alert">
          This recording cannot play. Reload the page, or try another browser.
        </p>
      )}
      <div className="player-bar" role="toolbar" aria-label="Player controls">
        <BarButton label={paused ? "Play" : "Pause"} keyName="k" onClick={togglePlay}>
          {paused ? <path d="M8 5v14l11-7z" /> : <path d="M6 5h4v14H6zM14 5h4v14h-4z" />}
        </BarButton>
        <BarButton label={muted ? "Unmute" : "Mute"} keyName="m" onClick={toggleMute}>
          <path d="M4 9v6h4l5 4V5L8 9z" />
          {muted ? (
            <path d="M16 9l5 6M21 9l-5 6" className="stroke" />
          ) : (
            <path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" className="stroke" />
          )}
        </BarButton>
        <input
          id="volume"
          className="player-volume"
          type="range"
          min="0"
          max="1"
          step={VOLUME_STEP}
          value={volume}
          aria-label="Volume"
          aria-valuetext={`${Math.round(volume * 100)}%`}
          onChange={(event) => setVolume(Number(event.currentTarget.value))}
        />
        {recording || liveRecording ? (
          <span className="player-timeline">
            <input
              className="player-seek"
              type="range"
              min="0"
              max={Math.max(
                recording ? mediaDuration : (liveRecording?.duration_ms ?? 0) / 1000,
                0,
              )}
              step="0.1"
              // On the step: the browser rounds any other value, and React then takes the
              // `change` after an `input` for a new one, which seeks back to the old place.
              value={
                Math.floor(
                  (recording
                    ? Math.min(mediaPosition, mediaDuration)
                    : (liveRecording?.duration_ms ?? 0) / 1000) * 10,
                ) / 10
              }
              aria-label="Seek"
              aria-valuetext={seekTime(
                recording ? Math.min(mediaPosition, mediaDuration) : seekEnd,
              )}
              onPointerMove={(event) => seekLabel.move(event, seekEnd)}
              onPointerLeave={seekLabel.leave}
              style={
                {
                  "--buffered": `${
                    mediaDuration
                      ? (bufferedEnd / mediaDuration) * 100
                      : liveRecording?.duration_ms
                        ? 100
                        : 0
                  }%`,
                } as CSSProperties
              }
              onChange={(event) => {
                const position = Number(event.currentTarget.value);
                if (!recording && liveRecording) {
                  const edge = liveRecording.duration_ms / 1000;
                  if (position >= edge - 1) onLive?.();
                  else onRewind?.(position);
                  return;
                }
                const video = container.current?.querySelector("video");
                if (video) {
                  video.currentTime = position;
                }
                if (
                  recording?.live &&
                  liveRecording &&
                  position >= liveRecording.duration_ms / 1000 - 1
                ) {
                  onLive?.();
                }
                changed();
              }}
            />
            {seekEnd > 0 && (
              <span className="chapter-ticks" aria-hidden="true">
                {(recording ?? liveRecording)?.chapters?.map(
                  ({ offset_ms }) =>
                    offset_ms <= seekEnd * 1000 && (
                      <span key={offset_ms} style={{ left: `${offset_ms / (seekEnd * 10)}%` }} />
                    ),
                )}
              </span>
            )}
          </span>
        ) : (
          <span className="player-live" data-live={live || undefined}>
            LIVE
          </span>
        )}
        {recording?.live && (
          <button
            type="button"
            className="player-live"
            data-live={
              mediaPosition >= (liveRecording?.duration_ms ?? recording.duration_ms) / 1000 - 1 ||
              undefined
            }
            onClick={() => onLive?.()}
            aria-label="Return to live"
          >
            LIVE
          </button>
        )}
        {!recording && liveRecording && (
          <button
            type="button"
            className="player-live"
            data-live
            onClick={() => onLive?.()}
            aria-label="Return to live"
          >
            LIVE
          </button>
        )}
        {recording && (
          // Where the picture is and how long the recording runs, as on a video site.
          <span className="player-time">
            {formatDuration(Math.min(mediaPosition, mediaDuration) * 1000)} /{" "}
            {formatDuration(mediaDuration * 1000)}
          </span>
        )}
        <span className="player-gap" />
        <SeekLabel hover={seekLabel.hover} />
        {clip && <ClipControl {...clip} />}
        <div className="player-settings">
          <BarButton
            label={settings ? "Close settings" : "Settings"}
            keyName=""
            buttonRef={settingsButton}
            onClick={() => setSettings((open) => !open)}
          >
            <path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z" className="stroke" />
            <path
              d="M19 12l2-1-2-4-2 1-2-1V5h-5v2L8 8 6 7l-2 4 2 1v2l-2 1 2 4 2-1 2 1v2h5v-2l2-1 2 1 2-4-2-1z"
              className="stroke"
            />
          </BarButton>
          {settings && (
            // A group, not a menu: it holds radios and a checkbox, which Tab reaches.
            // biome-ignore lint/a11y/useSemanticElements: the fieldsets inside are the form's groups
            <div className="player-settings-menu" role="group" aria-label="Player settings">
              <fieldset>
                <legend>Quality</legend>
                <label>
                  <input
                    type="radio"
                    name="quality"
                    checked={pinnedRung === undefined}
                    onChange={() => {
                      setPinnedRung(undefined);
                      player?.setRung(undefined);
                    }}
                  />
                  Auto
                </label>
                {status.rungs.map((rung) => (
                  <label key={rung.id}>
                    <input
                      type="radio"
                      name="quality"
                      checked={pinnedRung === rung.id}
                      onChange={() => {
                        setPinnedRung(rung.id);
                        player?.setRung(rung);
                      }}
                    />
                    {rung.height ? `${rung.height}p` : rung.id}
                  </label>
                ))}
              </fieldset>
              {!recording && (
                <fieldset>
                  <legend>Playback speed</legend>
                  <button
                    type="button"
                    disabled={
                      status.latency !== undefined &&
                      status.latency.ms <= status.latency.targetMs + 250
                    }
                    onClick={() => {
                      const next = speed === 1 ? 1.25 : speed === 1.25 ? 0.75 : 1;
                      setSpeed(next);
                      player?.setPlaybackRate(next);
                    }}
                  >
                    {speed}x
                  </button>
                </fieldset>
              )}
              {recording && (
                <fieldset>
                  <legend>Playback speed</legend>
                  {[0.75, 1, 1.25, 1.5, 2].map((rate) => (
                    <label key={rate}>
                      <input
                        type="radio"
                        name="speed"
                        checked={speed === rate}
                        onChange={() => {
                          setSpeed(rate);
                          const video = container.current?.querySelector("video");
                          if (video) video.playbackRate = rate;
                        }}
                      />
                      {rate}x
                    </label>
                  ))}
                </fieldset>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={stats}
                  onChange={(event) => {
                    setStats(event.currentTarget.checked);
                    onStats?.(event.currentTarget.checked);
                  }}
                />
                Stats for nerds
              </label>
              <button
                type="button"
                className="player-settings-keys"
                onClick={() => openKeys(settingsButton.current)}
              >
                Keyboard shortcuts
                <kbd>?</kbd>
              </button>
            </div>
          )}
        </div>
        {document.pictureInPictureEnabled && (
          <BarButton
            label={pip ? "Leave picture in picture" : "Picture in picture"}
            keyName="i"
            onClick={togglePip}
          >
            <path d="M3 5h18v14H3z" className="stroke" />
            <path d="M12 12h7v5h-7z" />
          </BarButton>
        )}
        {onTheater && (
          <BarButton
            label={theater ? "Leave theater mode" : "Theater mode"}
            keyName="t"
            onClick={onTheater}
          >
            <path d="M3 5h18v14H3zM15 5v14" className="stroke" />
          </BarButton>
        )}
        <BarButton
          label={fullscreen ? "Leave full screen" : "Full screen"}
          keyName="f"
          onClick={toggleFullscreen}
        >
          {fullscreen ? (
            <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" className="stroke" />
          ) : (
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" className="stroke" />
          )}
        </BarButton>
      </div>
      <ShortcutsDialog ref={keysDialog} shortcuts={shortcuts} onClose={closedKeys} />
    </div>
  );
}

function BarButton({
  label,
  keyName,
  onClick,
  buttonRef,
  children,
}: {
  label: string;
  keyName?: string;
  onClick: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
  children: ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="player-button"
      aria-label={label}
      aria-keyshortcuts={keyName || undefined}
      title={keyName ? `${label} (${keyName})` : label}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        {children}
      </svg>
    </button>
  );
}

/** Where a key press landed, for the table in player-keys.ts. */
function placeOf(target: EventTarget | null): Place {
  if (!(target instanceof HTMLElement)) return { tag: "", editable: false, inDialog: false };
  return {
    tag: target.tagName,
    inputType: target instanceof HTMLInputElement ? target.type : undefined,
    editable: target.isContentEditable,
    // A closed dialog keeps the focus until the browser next lays out, so only an open one counts.
    inDialog: target.closest("dialog[open], [role=dialog]") !== null,
  };
}

function seekMedia(container: RefObject<HTMLDivElement | null>, seconds: number): void {
  const video = container.current?.querySelector("video");
  if (!video) return;
  video.currentTime = Math.min(
    Math.max(0, video.currentTime + seconds),
    Number.isFinite(video.duration) ? video.duration : 0,
  );
}

/**
 * Opens or closes picture in picture. The fallback tier draws into a video element; the live
 * tier draws into a canvas, which is passed through a video element made for the purpose.
 */
async function pictureInPicture(container: HTMLElement, shown: (on: boolean) => void) {
  if (document.pictureInPictureElement) {
    await document.exitPictureInPicture();
    return;
  }
  // Engines started behind the one on screen sit in invisible layers.
  const picture = [...container.querySelectorAll<HTMLElement>("video, canvas")].find(
    (element) => element.parentElement && getComputedStyle(element.parentElement).opacity !== "0",
  );
  let video: HTMLVideoElement;
  let done = () => {};
  if (picture instanceof HTMLVideoElement) {
    video = picture;
  } else if (picture instanceof HTMLCanvasElement) {
    const stream = picture.captureStream();
    video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    video.style.cssText = "position: fixed; width: 1px; height: 1px; opacity: 0";
    document.body.append(video);
    await video.play();
    done = () => {
      for (const track of stream.getTracks()) track.stop();
      video.remove();
    };
  } else {
    return;
  }
  video.addEventListener(
    "leavepictureinpicture",
    () => {
      shown(false);
      done();
    },
    { once: true },
  );
  try {
    await video.requestPictureInPicture();
    shown(true);
  } catch (error) {
    done();
    throw error;
  }
}
