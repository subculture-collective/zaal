// The channel's row under the video: its avatar with LIVE, its name, the stream's title, category
// and tags, live viewers, how long it has been live and the player's status, then the front row,
// the link to a new clip and sharing. The Clip control itself is in the player's bar. While a
// finished recording plays, the row shows the recording's own title, category, age and views
// instead of the channel's current title and tags, live viewers and uptime.
import { type ReactNode, useEffect, useState } from "react";
import { categoryPage } from "../../category.ts";
import { channelPage } from "../../channel.ts";
import { type ChannelInfo, languageName } from "../../channel-info.ts";
import { formatDuration, type Recording } from "../../past.ts";
import { type RecordingRow, recordingRow } from "../../watch-info.ts";
import { Avatar } from "../Avatar.tsx";
import { SummaryLink } from "../BroadcastSummaries.tsx";
import { FollowButton } from "../FollowButton.tsx";
import { ShareControl } from "../ShareControl.tsx";
import { viewers } from "./ChannelRail.tsx";
import { ReportMenu } from "./ReportMenu.tsx";

interface Props {
  name: string;
  stream: string;
  /** Undefined while unknown, or when the channel is not in the directory. */
  viewerCount: number | undefined;
  live: boolean;
  /** The player's status line (#status). */
  status: string;
  /** The front row button, and what goes with Clip: the length of a clip and its link. */
  actions: ReactNode;
  /** What the streamer says about the stream; undefined while unknown. */
  info?: ChannelInfo;
  /** The finished recording that plays, if one does; the growing one of a live broadcast is not. */
  recording?: Recording;
  /** A recording was asked for and is still loading, so there is no title to show yet. */
  recordingLoading?: boolean;
  /** The link Share copies, read at the click. */
  shareUrl: () => string;
  /** A link to the current position of a finished recording, when available. */
  shareTimestampedUrl?: () => string;
}

export function ChannelBar({
  name,
  stream,
  viewerCount,
  live,
  status,
  actions,
  info,
  recording,
  recordingLoading = false,
  shareUrl,
  shareTimestampedUrl,
}: Props) {
  const startedAt = useStartedAt(stream, live && !recording);
  const uptime = useUptime(startedAt);
  const now = useMinuteClock(recording !== undefined);
  const past = recording ? recordingRow(recording, now) : undefined;
  return (
    <section className="channel-bar" aria-label="Channel">
      <a className="channel-badge" href={channelPage(stream)}>
        {/* Not aria-label, which would leave the LIVE shown on the badge out of the name. */}
        <span className="sr">{name}'s channel</span>
        <Avatar name={name} url={info?.avatar_url} />
        {live && !past && <span className="live-tag">LIVE</span>}
      </a>
      <div className="channel-who">
        <h1>
          <a href={channelPage(stream)}>{name}</a>
        </h1>
        {past ? (
          <>
            <p className="channel-title">{past.title}</p>
            {past.category && <RecordingCategory category={past.category} />}
            {recording && <SummaryLink broadcast={stream} id={recording.id} />}
          </>
        ) : recordingLoading ? null : (
          <>
            {info?.title ? (
              <p className="channel-title">{info.title}</p>
            ) : (
              <p className="quiet channel-what">{live ? "Live on Zaal" : "Offline"}</p>
            )}
            {info && <StreamTags info={info} />}
          </>
        )}
      </div>
      <div className="channel-side">
        <div className="channel-actions">
          <FollowButton
            channel={{
              name,
              broadcast: stream,
              viewers: viewerCount,
              title: info?.title,
              category: info?.category,
              tags: info?.tags,
              language: info?.language,
              mature: info?.mature,
            }}
            live={live}
          />
          {actions}
          <ShareControl
            url={shareUrl}
            timestampedUrl={shareTimestampedUrl}
            label="Share"
            title={`${name} on Zaal`}
          />
          <ReportMenu target={{ type: "channel", id: name }} subject={name} />
        </div>
        <p className="channel-numbers">
          {past && <RecordingNumbers row={past} />}
          {!past && viewerCount !== undefined && (
            <span className="viewers" title="Watching now">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 8c0-4 4-6 8-6s8 2 8 6z" />
              </svg>
              {viewers(viewerCount)}
            </span>
          )}
          {!past && uptime && (
            <span className="uptime" title="Live for">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <circle cx="12" cy="12" r="8" className="stroke" />
                <path d="M12 8v4l3 2" className="stroke" />
              </svg>
              <span className="sr">Live for </span>
              <span className="mono">{uptime}</span>
            </span>
          )}
        </p>
        <output id="status" className="status mono">
          {status}
        </output>
      </div>
    </section>
  );
}

/** The category a finished recording was streamed under, linked to its page. */
function RecordingCategory({ category }: { category: string }) {
  return (
    <ul className="stream-tags" aria-label="About the recording">
      <li className="stream-category" title="Category">
        <a href={categoryPage(category)}>{category}</a>
      </li>
    </ul>
  );
}

/** When a recording was streamed, as how long ago with the full date on hover, and its views. */
function RecordingNumbers({ row }: { row: RecordingRow }) {
  return (
    <>
      {row.age &&
        (row.startedAt ? (
          <time className="recording-age" dateTime={row.startedAt} title={fullDate(row.startedAt)}>
            {row.age}
          </time>
        ) : (
          <span className="recording-age">{row.age}</span>
        ))}
      {row.views && <span className="recording-views">{row.views}</span>}
    </>
  );
}

function fullDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
}

/** The stream's category, mature flag, language and tags, when the streamer set any. */
function StreamTags({ info }: { info: ChannelInfo }) {
  if (!info.category && !info.mature && !info.language && info.tags.length === 0) return null;
  return (
    <ul className="stream-tags" aria-label="About the stream">
      {info.category && (
        <li className="stream-category" title="Category">
          <a href={categoryPage(info.category)}>{info.category}</a>
        </li>
      )}
      {info.mature && (
        <li className="stream-mature" title="The streamer marked this stream for adults">
          Mature
        </li>
      )}
      {info.language && (
        <li className="tag" title="Language">
          {languageName(info.language)}
        </li>
      )}
      {info.tags.map((tag) => (
        <li key={tag} className="tag">
          {tag}
        </li>
      ))}
    </ul>
  );
}

/** When the broadcast in progress began, from its recording so far (#165). */
function useStartedAt(stream: string, live: boolean): number | undefined {
  const [startedAt, setStartedAt] = useState<number | undefined>();
  useEffect(() => {
    if (!live) {
      setStartedAt(undefined);
      return;
    }
    let current = true;
    const query = new URLSearchParams({ broadcast: stream, live: "1" });
    fetch(`/api/vods?${query}`)
      .then((response) => (response.ok ? response.json() : { recordings: [] }))
      .then(({ recordings }: { recordings: (Recording & { live?: boolean })[] }) => {
        const started = recordings.find((recording) => recording.live)?.started_at;
        if (current && started) setStartedAt(Date.parse(started));
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [stream, live]);
  return startedAt;
}

/** The time, read again every minute while `running`, so that "5 minutes ago" keeps up. */
function useMinuteClock(running: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

function useUptime(startedAt: number | undefined): string | undefined {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startedAt === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (startedAt === undefined) return undefined;
  return formatDuration(Math.max(0, now - startedAt));
}
