import { useEffect, useState } from "react";
import { api, type User } from "../account-api.ts";
import { broadcastOf } from "../channel.ts";
import { pastBroadcasts, type Recording } from "../past.ts";
import { watchViewer } from "../viewer.ts";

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
      {id ? <Report broadcast={stream} id={id} /> : <Recordings broadcast={broadcast} />}
    </section>
  );
}

function Recordings({ broadcast }: { broadcast: string }) {
  const [rows, setRows] = useState<Recording[] | null>();
  useEffect(() => {
    let active = true;
    void pastBroadcasts(broadcast, { hidden: true })
      .catch(() => undefined)
      .then((list) => {
        if (active) setRows(list ?? null);
      });
    return () => {
      active = false;
    };
  }, [broadcast]);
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

function Report({ broadcast, id }: { broadcast: string; id: string }) {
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
          <h3>Playback quality</h3>
          {data.qoe ? (
            <pre style={{ overflowX: "auto" }}>{data.qoe}</pre>
          ) : (
            <p>Playback quality unavailable.</p>
          )}
        </>
      )}
      <a href="/desk#summary">All broadcasts</a>
    </>
  );
}
