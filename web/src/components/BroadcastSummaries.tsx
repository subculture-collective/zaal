import { useEffect, useState } from "react";
import { api, type User } from "../account-api.ts";
import { broadcastOf } from "../channel.ts";
import { pastBroadcasts, type Recording } from "../past.ts";
import { noData, type StreamTotals } from "../stream-summary.ts";
import { watchViewer } from "../viewer.ts";
import { StreamSummary } from "./StreamSummary.tsx";

function summaryURL(broadcast: string, id: string) {
  return `/desk?${new URLSearchParams({ broadcast, recording: id })}#summary`;
}

export function SummaryLink({ broadcast, id }: { broadcast: string; id: string }) {
  const [user, setUser] = useState<User | null>();
  useEffect(() => watchViewer(setUser), []);
  if (
    user?.role !== "admin" &&
    !(user?.role === "streamer" && broadcastOf(user.name) === broadcast)
  )
    return null;
  return <a href={summaryURL(broadcast, id)}>Broadcast summary</a>;
}

interface Summary {
  peak: number | null;
  average: number | null;
  follows: number | null;
  messages: number | null;
  clips: number;
  qoe: string;
}

export function BroadcastSummaries({ broadcast }: { broadcast: string }) {
  const query = new URLSearchParams(location.search);
  const id = query.get("recording");
  const stream = query.get("broadcast") || broadcast;
  return (
    <section id="summary">
      <h2>Broadcast summaries</h2>
      <Summaries broadcast={stream} recording={id} />
    </section>
  );
}

// The streams on record, with one of them open. A link to a recording opens its stream; a
// recording from before streams were recorded opens the older estimates from playback events.
function Summaries({ broadcast, recording }: { broadcast: string; recording: string | null }) {
  const [streams, setStreams] = useState<StreamTotals[] | null>();
  const [recordings, setRecordings] = useState<Recording[] | null>();
  const [chosen, setChosen] = useState<number>();
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ broadcast });
    void api<{ streams: StreamTotals[] }>("GET", `/api/channel/streams?${query}`)
      .catch(() => null)
      .then((value) => {
        if (active) setStreams(value?.streams ?? null);
      });
    void pastBroadcasts(broadcast, { hidden: true })
      .catch(() => undefined)
      .then((list) => {
        if (active) setRecordings(list ?? null);
      });
    return () => {
      active = false;
    };
  }, [broadcast]);
  if (streams === undefined) return <p>Loading streams…</p>;
  const linked = streams?.find((stream) => stream.recording === recording);
  if (recording && !linked) return <Report broadcast={broadcast} id={recording} />;
  if (!streams?.length)
    return (
      <>
        <p>
          {streams
            ? `${noData}. A stream’s figures appear here once it ends.`
            : "Stream figures unavailable."}
        </p>
        <Recordings broadcast={broadcast} rows={recordings} />
      </>
    );
  const selected = streams.find((stream) => stream.id === chosen) ?? linked ?? streams[0];
  const recorded = recordings?.find((row) => row.id === selected.recording);
  const others = recordings?.filter((row) => !streams.some((s) => s.recording === row.id));
  return (
    <>
      <label>
        Stream
        <select value={selected.id} onChange={(event) => setChosen(Number(event.target.value))}>
          {streams.map((stream) => (
            <option key={stream.id} value={stream.id}>
              {stream.title || "Past broadcast"} · {new Date(stream.started_at).toLocaleString()}
            </option>
          ))}
        </select>
      </label>
      <StreamSummary
        key={selected.id}
        broadcast={broadcast}
        id={selected.id}
        recordings={recordings}
      />
      {recorded && <PlaybackQuality key={recorded.id} broadcast={broadcast} id={recorded.id} />}
      {others && others.length > 0 && (
        <>
          <h3>Recordings without stream figures</h3>
          <Recordings broadcast={broadcast} rows={others} />
        </>
      )}
    </>
  );
}

function Recordings({ broadcast, rows }: { broadcast: string; rows?: Recording[] | null }) {
  if (rows === undefined) return <p>Loading recordings…</p>;
  if (!rows) return <p>Recordings unavailable.</p>;
  if (!rows.length) return <p>No finished broadcasts yet.</p>;
  return (
    <ul>
      {rows.map((row) => (
        <li key={row.id}>
          <a href={summaryURL(broadcast, row.id)}>
            {row.title || "Past broadcast"} ·{" "}
            {row.started_at ? new Date(row.started_at).toLocaleString() : row.id}
          </a>
        </li>
      ))}
    </ul>
  );
}

// What the server derives from a recording: undefined while loading, null if it cannot.
function useRecordingSummary(broadcast: string, id: string) {
  const [data, setData] = useState<Summary | null>();
  useEffect(() => {
    let active = true;
    void api<Summary>(
      "GET",
      `/api/vods/${encodeURIComponent(broadcast)}/${encodeURIComponent(id)}/summary`,
    )
      .catch(() => null)
      .then((value) => {
        if (active) setData(value);
      });
    return () => {
      active = false;
    };
  }, [broadcast, id]);
  return data;
}

function Quality({ report }: { report: string | undefined }) {
  return (
    <>
      <h3>Playback quality</h3>
      {report ? (
        <pre style={{ overflowX: "auto" }}>{report}</pre>
      ) : (
        <p>Playback quality unavailable.</p>
      )}
    </>
  );
}

function PlaybackQuality({ broadcast, id }: { broadcast: string; id: string }) {
  const data = useRecordingSummary(broadcast, id);
  return data === undefined ? <p>Loading playback quality…</p> : <Quality report={data?.qoe} />;
}

function Report({ broadcast, id }: { broadcast: string; id: string }) {
  const data = useRecordingSummary(broadcast, id);
  return (
    <>
      <p>
        {broadcast} · {id}
      </p>
      {data === undefined ? (
        <p>Loading summary…</p>
      ) : !data ? (
        <p>Summary unavailable.</p>
      ) : (
        <>
          <dl>
            <dt>Peak viewers</dt>
            <dd>{data.peak ?? "Unavailable"}</dd>
            <dt>Average viewers</dt>
            <dd>{data.average?.toFixed(1) ?? "Unavailable"}</dd>
            <dt>New follows still active</dt>
            <dd>{data.follows ?? "Unavailable"}</dd>
            <dt>Chat messages retained</dt>
            <dd>{data.messages ?? "Unavailable"}</dd>
            <dt>Clips</dt>
            <dd>{data.clips}</dd>
          </dl>
          <p className="quiet">
            Viewer estimates use five-second player samples. Missing samples can lower the counts.
          </p>
          <Quality report={data.qoe} />
        </>
      )}
      <a href="/desk#summary">All broadcasts</a>
    </>
  );
}
