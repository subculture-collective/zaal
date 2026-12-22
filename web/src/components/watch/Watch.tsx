// The watch page, laid out like Twitch around a player that works like YouTube's: live channels
// on the left, the video with the channel's row under it, and chat in a column on the right
// whose width the viewer sets. Live viewers see messages as they arrive and can send; a viewer
// behind live, or on a past broadcast, gets a replay against the picture with no input.

import { Centrifuge } from "centrifuge";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Lookup, lookupCard } from "../../../chat/card.ts";
import { loadReplay, type ReplayMessage, reached, replayLine } from "../../../chat/replay.ts";
import type { ChatRoom } from "../../../chat/room.ts";
import type { Player, PlayerOptions } from "../../../player/index.ts";
import { channelOf, channelPage } from "../../channel.ts";
import { viewerName } from "../../chat-session.ts";
import { type ChatConfig, chatConfig, watchConfig } from "../../config.ts";
import { entryTo } from "../../entry.ts";
import { frontRowSeats } from "../../frontrow.ts";
import { startHeartbeat } from "../../heartbeat.ts";
import {
  allowsMature,
  confirmMature,
  homeHref,
  matureConfirmed,
  matureWarning,
  preferencesHref,
} from "../../mature.ts";
import { mediaAbout } from "../../media-session.ts";
import { formatDuration, pastBroadcasts, type Recording, vodPage } from "../../past.ts";
import { watchPoints } from "../../player-points.ts";
import { savePosition } from "../../progress.ts";
import { relaySession } from "../../session.ts";
import { tabTitleOfPage } from "../../tab-title.ts";
import { watchViewer } from "../../viewer.ts";
import { isFinished, watchTabTitle } from "../../watch-info.ts";
import { watchState } from "../../watchState.ts";
import "../../styles/watch.css";
import { Videos } from "../Channel.tsx";
import { useCard } from "../ChatCard.tsx";
import { useEmotes } from "../ChatEmote.tsx";
import { ChatLog } from "../ChatLog.tsx";
import { ChatPanel } from "../ChatPanel.tsx";
import { useReport } from "../ChatReport.tsx";
import { PointBalance } from "../PointBalance.tsx";
import { PlayerFrame } from "../player/PlayerFrame.tsx";
import { usePlayer } from "../player/usePlayer.ts";
import {
  type PlayerStatus,
  type StatusActions,
  statusText,
  usePlayerStatus,
} from "../player/usePlayerStatus.ts";
import { Rewards } from "../Rewards.tsx";
import { About } from "./About.tsx";
import { ChannelBar } from "./ChannelBar.tsx";
import { ChannelRail } from "./ChannelRail.tsx";
import { ChatColumn } from "./ChatColumn.tsx";
import { ClipStatus } from "./ClipStatus.tsx";
import { OfflineCard } from "./OfflineCard.tsx";
import { SaveHighlight } from "./SaveHighlight.tsx";
import { useStored } from "./stored.ts";
import { useChannelInfoState } from "./useChannelInfo.ts";
import { useClip } from "./useClip.ts";
import { useLiveChannels } from "./useLiveChannels.ts";
import { useMediaSession } from "./useMediaSession.ts";
import { useLastBroadcast, useMisses } from "./useOffline.ts";
import { useRaid } from "./useRaid.ts";

export type WatchProps = {
  /** The router keeps the player mounted and shows this compact, restoreable surface elsewhere. */
  minimized: boolean;
  onClose: () => void;
  onRestore: () => void;
  /** The watch query, including its leading question mark. */
  search: string;
  onSearchChange: (search: string) => void;
};

export function Watch({ minimized, onClose, onRestore, search, onSearchChange }: WatchProps) {
  // A session key owned by the router determines when this component begins a new watch. Keep
  // that session's inputs stable while it is minimized, even when the browser moves elsewhere.
  const initialSearch = useRef(search).current;
  const config = useMemo(() => watchConfig(import.meta.env, initialSearch), [initialSearch]);
  const chat = useMemo<ChatConfig>(
    () => chatConfig(import.meta.env, initialSearch),
    [initialSearch],
  );
  const options = useMemo<PlayerOptions>(
    () => ({
      broadcast: config.broadcast,
      ...("sessionUrl" in config
        ? { session: relaySession(config.sessionUrl, config.broadcast) }
        : { relayUrl: config.relayUrl }),
      muted: true,
      volume: 1,
      // The front row needs the control plane, which a page with relay tokens has.
      ...("sessionUrl" in config && {
        frontRow: frontRowSeats("/api/stage/front-row", config.broadcast),
      }),
    }),
    [config],
  );
  // The route owns the search string, so a minimized player can update its progress without
  // changing whichever page the viewer is browsing.
  const requestedRecording = useMemo(
    () => new URLSearchParams(initialSearch).get("recording"),
    [initialSearch],
  );
  const [recording, setRecording] = useState<Recording | null>(null);
  const [liveRecording, setLiveRecording] = useState<Recording | null>(null);
  // `t` (seconds) starts a recording in the URL there; the clip page links with it.
  const [rewindPosition, setRewindPosition] = useState<number | undefined>(() => {
    const t = Number(new URLSearchParams(initialSearch).get("t"));
    return requestedRecording && Number.isFinite(t) && t > 0 ? t : undefined;
  });
  const [recordingLoading, setRecordingLoading] = useState(requestedRecording !== null);
  // Playlist moments use the same player and maturity gate as a full recording.
  const end = useMemo(() => Number(new URLSearchParams(initialSearch).get("end")), [initialSearch]);
  const mediaRef = useRef<HTMLVideoElement | null>(null);
  // The same element as state, so what follows it (the system's media controls) sees it change.
  const [media, setMediaElement] = useState<HTMLVideoElement | null>(null);
  const setMedia = useCallback(
    (video: HTMLVideoElement | null) => {
      mediaRef.current = video;
      setMediaElement(video);
      if (!video || !requestedRecording || !Number.isFinite(end) || end <= (rewindPosition ?? 0))
        return;
      const stop = () => {
        if (video.currentTime >= end) {
          video.pause();
          video.removeEventListener("timeupdate", stop);
          video.currentTime = end;
        }
      };
      video.addEventListener("timeupdate", stop);
    },
    [requestedRecording, end, rewindPosition],
  );
  const getVideo = useCallback(() => mediaRef.current, []);
  const [stats, setStats] = useState(false);
  // The live chat's room, for the chat settings menu's channel modes.
  const [chatRoom, setChatRoom] = useState<ChatRoom | null>(null);
  const container = useRef<HTMLDivElement>(null);
  // A ladder such as live.hang/transcode.hang is recorded under its stream, live.hang.
  const stream = config.broadcast.split("/")[0] ?? config.broadcast;
  const { info, settled: infoSettled } = useChannelInfoState(stream);
  // A mature stream does not play, live or as a recording, until the viewer confirms; the page
  // waits for the info so a mature stream never starts. The confirmation lasts for the session.
  const [confirmed, setConfirmed] = useState(() => matureConfirmed(stream));
  useEffect(() => setConfirmed(matureConfirmed(stream)), [stream]);
  const gated = !infoSettled || (info?.mature === true && !confirmed && !allowsMature());
  const channels = useLiveChannels();
  const listed = channels?.find(
    (channel) => channel.broadcast === config.broadcast || channel.broadcast === stream,
  );
  const name = listed?.name ?? channelOf(stream);
  // Directory membership controls the offline card and recording refreshes.
  const live = listed !== undefined;
  const [seenLive, setSeenLive] = useState(false);
  useEffect(() => {
    if (live) setSeenLive(true);
  }, [live]);
  // A channel the directory leaves out shows the offline card in the player's place (#409). Only
  // a channel that exists has one: any other broadcast is not the directory's to call offline.
  const misses = useMisses(channels, config.broadcast, stream);
  const { card, mode, startLive, heartbeat } = watchState({
    gated,
    recordingLoading,
    channelExists: info !== undefined,
    recordingRequested: requestedRecording !== null,
    recording,
    seenLive,
    misses,
  });
  useRaid(config.broadcast, heartbeat && !minimized);
  const lastBroadcast = useLastBroadcast(stream, card);
  const player = usePlayer(
    container,
    options,
    { url: "/api/qoe", broadcast: config.broadcast },
    startLive,
  );
  const playerRef = useRef<Player | null>(null);
  playerRef.current = player;
  const [status, actions] = usePlayerStatus(player);
  const clip = useClip(player, stream, recording ?? undefined, mediaRef);
  const [, redraw] = useState(0);
  const changed = useCallback(() => redraw((n) => n + 1), []);

  useEffect(() => {
    let current = true;
    const load = async () => {
      // A link to a hidden recording plays it for its streamer and admins.
      const recordings = await pastBroadcasts(stream, { live: true, hidden: true }).catch(
        () => undefined,
      );
      if (!current) return;
      if (requestedRecording) {
        const found = recordings?.find((item) => item.id === requestedRecording);
        setRecording(found ?? null);
        setRecordingLoading(false);
      }
    };
    if (requestedRecording) {
      void load();
    }
    return () => {
      current = false;
    };
  }, [stream, requestedRecording]);

  // Nothing is named before the mature warning is answered: the player and video are null then.
  useMediaSession({
    player: mode === "live" ? player : null,
    paused: status.paused,
    video: mode === "rewind" || mode === "recording" ? media : null,
    recorded: (recording?.duration_ms ?? 0) / 1000,
    about: mediaAbout(name, info, recording, location.origin),
    changed,
  });

  const broadcast = listed?.broadcast;
  useEffect(() => {
    if (clip.signedIn && broadcast && startLive && player) return watchPoints(broadcast, player);
  }, [clip.signedIn, broadcast, startLive, player]);

  // Read once: later pages shown around the minimized player are not how the viewer got here.
  const [entry] = useState(() => entryTo(config.broadcast));
  useEffect(
    () =>
      startHeartbeat({
        broadcast: config.broadcast,
        entry,
        // The player starts playing, so it counts before it is made.
        watching: () => heartbeat && !(playerRef.current?.paused ?? false),
      }),
    [config.broadcast, heartbeat, entry],
  );

  // Keep following the same recording through the last upload, even when a
  // new broadcast starts or the viewer opened the growing playlist directly.
  const rewound = recording?.live ? recording.id : undefined;
  const finished = isFinished(recording);
  useEffect(() => {
    if (!rewound && (!live || recordingLoading || finished)) {
      setLiveRecording(null);
      return;
    }
    let current = true;
    const poll = () => {
      void pastBroadcasts(stream, { live: true, hidden: true })
        .then((items) => {
          if (!current || !items) return;
          setLiveRecording(items.find((item) => item.live) ?? null);
          if (rewound) {
            const updated = items.find((item) => item.id === rewound);
            if (updated) setRecording(updated);
          }
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 5_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [live, recordingLoading, finished, rewound, stream]);
  // Playlist excerpts and rewound live streams must not replace a full VOD position.
  useEffect(() => {
    const video = mediaRef.current;
    if (!video || !recording || recording.live || end > 0 || gated) return;
    let viewer: string | undefined;
    const stop = watchViewer((user) => {
      viewer = user?.name.toLowerCase();
    });
    let saved = 0;
    const remember = (event: Event) => {
      if (!viewer || video.seeking || !Number.isFinite(video.currentTime)) return;
      const seconds = Math.floor(video.currentTime);
      const complete = video.ended || seconds * 1000 >= recording.duration_ms - 3000;
      if (
        !complete &&
        (seconds < 5 || (event.type === "timeupdate" && Math.abs(seconds - saved) < 5))
      )
        return;
      saved = seconds;
      savePosition(viewer, {
        broadcast: stream,
        id: recording.id,
        seconds: complete ? 0 : seconds,
      });
    };
    video.addEventListener("timeupdate", remember);
    video.addEventListener("pause", remember);
    video.addEventListener("seeked", remember);
    video.addEventListener("ended", remember);
    return () => {
      stop();
      video.removeEventListener("timeupdate", remember);
      video.removeEventListener("pause", remember);
      video.removeEventListener("seeked", remember);
      video.removeEventListener("ended", remember);
    };
  }, [recording, stream, end, gated]);
  const chapters = (recording ?? liveRecording)?.chapters;
  const rewind = (position: number) => {
    if (liveRecording) {
      setRewindPosition(position);
      setRecording(liveRecording);
    }
  };
  useEffect(() => {
    if (recordingLoading || minimized) return;
    const params = new URLSearchParams(initialSearch);
    params.set("broadcast", config.broadcast);
    if (recording && !recording.live) params.set("recording", recording.id);
    else params.delete("recording");
    const next = `?${params}`;
    if (next !== search) onSearchChange(next);
  }, [
    recording,
    config.broadcast,
    initialSearch,
    minimized,
    onSearchChange,
    recordingLoading,
    search,
  ]);

  // The tab says what is playing: a finished recording's own title, otherwise the channel's.
  // While a requested recording loads the tab keeps what it had, not the channel's title.
  const tab = recordingLoading ? undefined : watchTabTitle(recording, info?.title, name);
  useEffect(() => {
    if (!minimized && tab !== undefined) tabTitleOfPage.setBase(tab);
  }, [minimized, tab]);

  const [railOpen, setRailOpen] = useStored("zaal-rail-open", false);
  const [dockedChat, setDockedChat] = useStored("zaal-chat-open", true);
  // A phone rotated to landscape starts with just the video. Toggling its overlay
  // leaves the viewer's portrait and desktop chat preference alone.
  const [landscape] = useState(() =>
    matchMedia("(max-width:960px) and (max-height:500px) and (orientation:landscape)"),
  );
  const [widePhone, setWidePhone] = useState(landscape.matches);
  const [overlay, setOverlay] = useState(false);
  useEffect(() => {
    const rotate = () => {
      setWidePhone(landscape.matches);
      setOverlay(false);
    };
    landscape.addEventListener("change", rotate);
    return () => landscape.removeEventListener("change", rotate);
  }, [landscape]);
  const floating = widePhone && !card && !gated;
  const chatOpen = floating ? overlay : dockedChat;
  const setChatOpen = floating ? setOverlay : setDockedChat;
  const [chatWidth, setChatWidth] = useStored("zaal-chat-width", 340);
  // On a phone the picture and channel identity remain in view while one supporting surface is
  // selected below them. Desktop keeps its normal reading order and chat owns the rewards entry.
  const [phoneTab, setPhoneTab] = useState<"chat" | "about" | "videos" | "rewards">("chat");
  // Shared with the theater preference on the account page (#264).
  const [theater, setTheater] = useStored("zaal-theater", false);
  const toggleTheater = useCallback(() => setTheater(!theater), [theater, setTheater]);
  useEffect(() => {
    // The header lives in the shell, outside this component.
    document.documentElement.toggleAttribute("data-theater", theater && !minimized);
    return () => document.documentElement.removeAttribute("data-theater");
  }, [theater, minimized]);
  const miniTitle =
    mode === "gated"
      ? "Mature stream needs confirmation"
      : mode === "offline"
        ? `${name} is offline`
        : (tab ?? name);

  return (
    <div
      className="watch"
      data-minimized={minimized || undefined}
      data-theater={theater && !minimized ? true : undefined}
      data-phone-tab={phoneTab}
      style={{ "--chat-width-saved": `${chatWidth}px` } as CSSProperties}
    >
      <ChannelRail
        channels={channels}
        open={railOpen}
        toggle={() => setRailOpen(!railOpen)}
        current={config.broadcast}
      />
      <div className="watch-main">
        {mode === "gated" ? (
          <MatureGate
            channel={name}
            waiting={!infoSettled}
            onConfirm={() => {
              confirmMature(stream);
              setConfirmed(true);
              // The pressed button goes away; keep the focus on the page it was on.
              document.getElementById("main")?.focus({ preventScroll: true });
            }}
          />
        ) : mode === "offline" ? (
          <OfflineCard name={name} stream={stream} info={info} last={lastBroadcast} />
        ) : (
          <PlayerFrame
            player={player}
            status={status}
            container={container}
            changed={changed}
            theater={theater}
            onTheater={toggleTheater}
            clip={
              clip.allowed
                ? {
                    signedIn: clip.signedIn,
                    label: recording ? "Clip from here" : "Clip the last 30 s",
                    busy: clip.result.state === "clipping",
                    onClip: clip.clip,
                  }
                : undefined
            }
            recording={recording ?? undefined}
            liveRecording={liveRecording ?? undefined}
            rewindPosition={rewindPosition}
            onRewind={rewind}
            onLive={() => setRecording(null)}
            onMedia={setMedia}
            onStats={setStats}
          />
        )}
        <ChannelBar
          name={name}
          stream={stream}
          viewerCount={listed?.viewers}
          live={live || (startLive && status.latency !== undefined && !status.problem)}
          info={info}
          recording={isFinished(recording) ? recording : undefined}
          recordingLoading={recordingLoading}
          shareUrl={() =>
            // A recording can also be shared without its current position.
            recording && !recording.live
              ? new URL(vodPage(config.broadcast, recording.id), location.origin).href
              : location.href
          }
          shareTimestampedUrl={
            recording && !recording.live
              ? () =>
                  new URL(
                    vodPage(config.broadcast, recording.id, mediaRef.current?.currentTime ?? 0),
                    location.origin,
                  ).href
              : undefined
          }
          status={
            card
              ? "offline"
              : stats
                ? `Tier ${status.tier ?? "—"} · transport ${status.transport} · ${status.rung?.height ? `${status.rung.height}p` : "rung —"} · ${
                    status.latency
                      ? `${(status.latency.ms / 1000).toFixed(2)} s behind live`
                      : "latency —"
                  }`
                : recording
                  ? recording.live
                    ? "rewound · LIVE returns to the live edge"
                    : "past broadcast"
                  : statusText(status)
          }
          actions={<FrontRowButton player={player} status={status} actions={actions} />}
        />
        <ClipStatus clip={clip} />
        {!gated && isFinished(recording) && (
          <SaveHighlight
            key={recording.id}
            broadcast={stream}
            recording={recording.id}
            video={getVideo}
          />
        )}
        <nav className="watch-phone-tabs" aria-label="Watch page sections">
          {[
            ["chat", "Chat"],
            ["about", "About"],
            ["videos", "Videos"],
            ["rewards", "Rewards"],
          ].map(([tab, label]) => (
            <button
              key={tab}
              type="button"
              aria-pressed={phoneTab === tab}
              onClick={() => {
                setPhoneTab(tab as typeof phoneTab);
                if (tab === "chat") setChatOpen(true);
              }}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="watch-panel watch-panel-videos">
          {!gated && !card && !!chapters?.length && (
            <section className="watch-chapters" aria-label="Chapters">
              <h2>Chapters</h2>
              <ol>
                {chapters.map(({ title, offset_ms }) => (
                  <li key={offset_ms}>
                    <button
                      type="button"
                      onClick={() => {
                        const seconds = offset_ms / 1000;
                        if (!recording) rewind(seconds);
                        else if (mediaRef.current) mediaRef.current.currentTime = seconds;
                      }}
                    >
                      <span>{formatDuration(offset_ms)}</span>
                      {title}
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {(card || phoneTab === "videos") && !gated && (
            <section className="watch-recent">
              <h2>Recent broadcasts</h2>
              <Videos broadcast={stream} limit={3} />
              <a href={channelPage(stream, "videos")}>All videos</a> ·{" "}
              <a href={channelPage(stream, "clips")}>Clips</a>
            </section>
          )}
        </div>
        {phoneTab === "rewards" && (
          <div className="watch-panel watch-panel-rewards">
            <PointBalance channel={channelOf(stream)} inline />
            <Rewards channel={channelOf(stream)} />
          </div>
        )}
        <div className="watch-panel watch-panel-about">
          <a className="channel-overview" href={channelPage(stream)}>
            Channel home and schedule
          </a>
          <About name={name} info={info} />
        </div>
      </div>
      {!chatOpen && (
        <button
          type="button"
          className="icon-button chat-expand"
          aria-label="Expand chat"
          title="Expand chat"
          onClick={() => setChatOpen(true)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M20 5v14M16 12H4m5-5-5 5 5 5" />
          </svg>
        </button>
      )}
      <div className="watch-chat-slot" hidden={!chatOpen}>
        <ChatColumn
          width={chatWidth}
          setWidth={setChatWidth}
          collapse={() => setChatOpen(false)}
          popOut={`/chat.html?${new URLSearchParams({ broadcast: stream })}`}
          room={recording ? null : chatRoom}
        >
          {recording ? (
            <ReplayChat config={chat} recording={recording} video={getVideo} />
          ) : (
            <ChatPanel config={chat} idPrefix="chat-" onRoom={setChatRoom} />
          )}
        </ChatColumn>
      </div>
      <div className="watch-mini-actions">
        <span title={miniTitle}>{miniTitle}</span>
        <button type="button" onClick={onRestore}>
          Return to player
        </button>
        <button type="button" aria-label="Close player" title="Close player" onClick={onClose}>
          ×
        </button>
      </div>
    </div>
  );
}

/**
 * Stands in for the picture of a mature stream until the viewer says they want to watch it. The
 * viewer can also leave for the home page or change the mature-content preference; neither
 * starts the player.
 */
function MatureGate({
  channel,
  waiting,
  onConfirm,
}: {
  channel: string;
  waiting: boolean;
  onConfirm: () => void;
}) {
  const confirm = useRef<HTMLButtonElement>(null);
  // Focus starts on Start watching, which is also the first choice in the tab order.
  useEffect(() => {
    if (!waiting) confirm.current?.focus();
  }, [waiting]);
  const { heading, text } = matureWarning(channel);
  return (
    <section className="mature-gate" aria-label="Mature stream">
      {!waiting && (
        <>
          <h2>{heading}</h2>
          <p>{text}</p>
          <div className="mature-choices">
            <button
              id="mature-confirm"
              ref={confirm}
              className="btn fill"
              type="button"
              onClick={onConfirm}
            >
              Start watching
            </button>
            <a className="btn" href={homeHref}>
              Go home
            </a>
          </div>
          <a className="mature-settings" href={preferencesHref}>
            Change mature content settings
          </a>
        </>
      )}
    </section>
  );
}

/** Offered while the stream's Stage room has a seat free, and while sitting in it. */
function FrontRowButton({
  player,
  status,
  actions: { setProblem, withdrawFrontRow },
}: {
  player: Player | null;
  status: PlayerStatus;
  actions: StatusActions;
}) {
  const [joining, setJoining] = useState(false);
  const onStage = status.tier === "stage";
  if (!onStage && !status.frontRow) return null;
  const frontRow = () => {
    if (!player) return;
    if (onStage) {
      player.leaveFrontRow();
      return;
    }
    setJoining(true);
    player
      .joinFrontRow()
      .catch((error: Error) => {
        withdrawFrontRow();
        setProblem(error.message);
      })
      .finally(() => setJoining(false));
  };
  return (
    <button id="front-row" className="btn" type="button" disabled={joining} onClick={frontRow}>
      {onStage ? "Leave the front row" : "Watch from the front row"}
    </button>
  );
}

function ReplayChat({
  config,
  recording,
  video,
}: {
  config: ChatConfig;
  recording: Recording;
  video: () => HTMLVideoElement | null;
}) {
  const [status, setStatus] = useState("loading replay");
  const [messages, setMessages] = useState<ReplayMessage[]>([]);
  // Each line says where in the video its message falls, for the time the row shows.
  const lines = useMemo(() => {
    const startedMs = Date.parse(recording.started_at ?? "");
    const span = Number.isNaN(startedMs)
      ? undefined
      : { startedMs, durationMs: recording.duration_ms };
    return messages.map((message, ordinal) => replayLine(message, ordinal, span));
  }, [messages, recording.started_at, recording.duration_ms]);
  // Seeking leaves the video playing or paused as it was. A millisecond on, so that the frame
  // shown is one the message has reached and it stays in the log.
  const seek = useCallback(
    (ms: number) => {
      const element = video();
      if (element) element.currentTime = (ms + 1) / 1000;
    },
    [video],
  );
  const [shown, setShown] = useState(0);
  const emotes = useEmotes(config.channel);
  const [lookup, setLookup] = useState<Lookup | undefined>();
  const [viewer, setViewer] = useState<string | null>(null);
  const report = useReport(config.channel, viewer);
  const card = useCard(lookup, viewer, undefined, emotes, report.open);
  useEffect(() => {
    void viewerName().then(setViewer);
  }, []);
  useEffect(() => {
    let current = true;
    if (!recording.started_at) {
      setStatus("no chat replay: the broadcast has no capture clock");
      return;
    }
    const started = Date.parse(recording.started_at);
    const client = new Centrifuge(config.gatewayUrl);
    client.connect();
    const read: Lookup = (target) =>
      lookupCard((method, data) => client.rpc(method, data), config.channel, target);
    setLookup(() => read);
    void loadReplay(
      (method, data) => client.rpc(method, data),
      config.channel,
      started,
      started + recording.duration_ms,
    ).then(
      (found) => {
        if (!current) return;
        setMessages(found);
        setStatus(`${found.length} messages in ${config.channel}`);
      },
      (error: Error) => {
        if (current) setStatus(`chat replay failed: ${error.message}`);
      },
    );
    return () => {
      current = false;
      client.disconnect();
    };
  }, [config, recording]);

  useEffect(() => {
    if (!recording.started_at) return;
    const started = Date.parse(recording.started_at);
    const timer = setInterval(() => {
      const element = video();
      const due = reached(messages, started + (element?.currentTime ?? 0) * 1000);
      setShown((current) => (due === current ? current : due));
    }, 100);
    return () => clearInterval(timer);
  }, [messages, recording.started_at, video]);

  return (
    <section className="chat-panel" aria-label="Chat replay">
      <p id="chat-status" role="status" className="chat-status">
        {status}
      </p>
      <ChatLog
        id="chat-log"
        lines={lines.slice(0, shown)}
        viewer={viewer}
        emotes={emotes}
        onSeek={seek}
        onUser={card.open}
        onReport={report.open}
      >
        {card.dialog}
      </ChatLog>
      <p id="chat-replay-note" className="chat-replay-note">
        {recording.live ? "Chat replay. Go back to live to chat." : "Chat replay."}
      </p>
      {report.dialog}
    </section>
  );
}
