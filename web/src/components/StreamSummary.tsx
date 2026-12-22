// One past broadcast on the producer desk: its figures against the stream before, and a
// timeline of its recording with where chat messages, follows and clips fall. The figures are
// the counts controld stores (control/history), so they outlive the players' playback events.

import { type CSSProperties, useEffect, useState } from "react";
import { api } from "../account-api.ts";
import { formatDuration, type Recording, vodPage } from "../past.ts";
import {
  kinds,
  noData,
  recordingStartMs,
  type StreamMinute,
  type StreamTotals,
  streamSeconds,
  tiles,
  timeline,
} from "../stream-summary.ts";
import "../styles/summary.css";

interface Detail {
  stream: StreamTotals;
  previous: StreamTotals | null;
  minutes: StreamMinute[];
}

interface Props {
  broadcast: string;
  id: number;
  /** The channel's recordings: undefined while loading, null if they cannot be listed. */
  recordings: Recording[] | null | undefined;
}

export function StreamSummary({ broadcast, id, recordings }: Props) {
  const [detail, setDetail] = useState<Detail | null>();
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ broadcast });
    void api<Detail>("GET", `/api/channel/streams/${id}?${query}`)
      .catch(() => null)
      .then((value) => {
        if (active) setDetail(value?.stream ? value : null);
      });
    return () => {
      active = false;
    };
  }, [broadcast, id]);
  if (detail === undefined) return <p>Loading figures…</p>;
  if (!detail) return <p>Stream figures unavailable.</p>;
  const { stream, previous } = detail;
  return (
    <>
      <dl className="stat-tiles">
        {tiles(stream, previous).map((tile) => (
          <div key={tile.label}>
            <dt>{tile.label}</dt>
            <dd>{tile.value}</dd>
            {tile.change && <dd>{tile.change}</dd>}
          </div>
        ))}
      </dl>
      <p className="quiet">
        {previous
          ? `Changes compare with the stream of ${new Date(previous.started_at).toLocaleString()}.`
          : "This is the first stream on record, so there is nothing to compare it with."}
      </p>
      <h3>Timeline</h3>
      <Timeline broadcast={broadcast} detail={detail} recordings={recordings} />
      {detail.minutes.length > 0 && (
        <p>
          <a
            className="btn"
            href={`/api/channel/streams/${id}/minutes.csv?${new URLSearchParams({ broadcast })}`}
            download
          >
            Download CSV
          </a>
        </p>
      )}
    </>
  );
}

function Timeline({
  broadcast,
  detail: { stream, minutes },
  recordings,
}: {
  broadcast: string;
  detail: Detail;
  recordings: Props["recordings"];
}) {
  if (recordings === undefined) return <p>Loading timeline…</p>;
  if (!minutes.some((minute) => minute.follows !== null))
    return <p>{stream.counting ? "Still counting. Check back in a few minutes." : noData}</p>;
  // Without its recording the timeline still shows when things happened, with nothing to open.
  const recording = recordings?.find((row) => row.id === stream.recording);
  const start =
    (recording && (Date.parse(recording.started_at ?? "") || recordingStartMs(recording.id))) ||
    Date.parse(stream.started_at);
  const seconds = recording ? recording.duration_ms / 1000 : (streamSeconds(stream) ?? 0);
  const slots = timeline(minutes, start, seconds);
  const known = kinds.filter(({ key }) => minutes.some((minute) => minute[key] !== null));
  const open = (at: number) => recording && vodPage(broadcast, recording.id, at);
  const time = (at: number) => formatDuration(at * 1000);
  return (
    <>
      {stream.counting && <p>Still counting the last few minutes.</p>}
      {!recording && <p>There is no recording of this stream to open.</p>}
      {slots.length === 0 ? (
        <p>No marks: no chat messages, follows or clips were counted.</p>
      ) : (
        <>
          <div className="timeline">
            {kinds.map(({ key, label, one, many }) => {
              const most = Math.max(...slots.map((slot) => slot.marks[key]?.count ?? 0));
              return (
                <div className="timeline-row" key={key}>
                  <span>{label}</span>
                  {known.some((kind) => kind.key === key) ? (
                    // The list below says the same to keyboards and screen readers.
                    <div className="timeline-track" aria-hidden="true">
                      {slots.map((slot) => {
                        const mark = slot.marks[key];
                        if (!mark) return null;
                        const title = `${time(mark.at)} · ${mark.count} ${mark.count === 1 ? one : many}`;
                        const style = {
                          left: `${seconds > 0 ? (mark.at / seconds) * 100 : 0}%`,
                          "--share": mark.count / most,
                        } as CSSProperties;
                        const href = open(mark.at);
                        return href ? (
                          <a key={slot.at} href={href} title={title} style={style} tabIndex={-1}>
                            <span />
                          </a>
                        ) : (
                          <i key={slot.at} title={title} style={style}>
                            <span />
                          </i>
                        );
                      })}
                    </div>
                  ) : (
                    <span className="quiet">{noData}</span>
                  )}
                </div>
              );
            })}
            <p className="timeline-axis quiet">
              <span>0:00</span>
              <span>{time(seconds)}</span>
            </p>
          </div>
          <details>
            <summary>List these moments</summary>
            <table className="moments">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  {kinds.map(({ key, label }) => (
                    <th scope="col" key={key}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {slots.map((slot) => {
                  const href = open(slot.at);
                  return (
                    <tr key={slot.at}>
                      <th scope="row">
                        {href ? <a href={href}>{time(slot.at)}</a> : time(slot.at)}
                      </th>
                      {kinds.map(({ key }) => (
                        <td key={key}>
                          {known.some((kind) => kind.key === key)
                            ? (slot.marks[key]?.count ?? 0)
                            : "–"}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </details>
        </>
      )}
    </>
  );
}
