// How much moderation a stream or a stretch of days needed, and who did it, above the activity
// log on the desk. Like the log, it reads each time its section opens.
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { api } from "../account-api.ts";
import { broadcastOf } from "../channel.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import { columns, type Figures, gaps, gone, ranges, rows, span } from "../moderation-figures.ts";
import type { StreamTotals } from "../stream-summary.ts";
import "../styles/summary.css";

async function read(channel: string, from_ms: number, to_ms: number): Promise<Figures> {
  const { client } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
  client.connect();
  try {
    const { data } = await client.rpc("chat:figures", { channel, from_ms, to_ms });
    if (!data?.total) throw new Error("no figures");
    return data as Figures;
  } finally {
    client.disconnect();
  }
}

export function ModerationFigures({ channel }: { channel: string }) {
  const broadcast = broadcastOf(channel);
  const open = useLocation().hash === "#activity-log";
  // The finished streams on record; undefined while they load, and empty if they cannot.
  const [streams, setStreams] = useState<StreamTotals[]>();
  const [chosen, setChosen] = useState("");
  // The figures and the times they are for, or a line saying why there are none.
  const [result, setResult] = useState<{ figures: Figures; from: number; to: number } | string>("");

  useEffect(() => {
    if (!open) return;
    let active = true;
    const query = new URLSearchParams({ broadcast });
    void api<{ streams: StreamTotals[] }>("GET", `/api/channel/streams?${query}`)
      .catch(() => null)
      .then((value) => {
        if (active) setStreams(value?.streams ?? []);
      });
    return () => {
      active = false;
    };
  }, [open, broadcast]);

  // The latest stream, until one is chosen.
  const choice = chosen || (streams?.length ? `stream:${streams[0].id}` : "days:7");
  useEffect(() => {
    if (!open || !streams) return;
    let active = true;
    const { from, to } = span(choice, streams, Date.now());
    setResult("Loading figures…");
    void read(`chat:${broadcast}`, from, to).then(
      (figures) => {
        if (active) setResult({ figures, from, to });
      },
      () => {
        if (active) setResult("Could not load the figures. Open this section again to retry.");
      },
    );
    return () => {
      active = false;
    };
  }, [open, broadcast, streams, choice]);

  return (
    <>
      <h3>Moderation figures</h3>
      <label>
        Figures for
        <select value={choice} onChange={(event) => setChosen(event.target.value)}>
          <optgroup label="Days">
            {ranges.map(([days, label]) => (
              <option key={days} value={`days:${days}`}>
                {label}
              </option>
            ))}
          </optgroup>
          {streams && streams.length > 0 && (
            <optgroup label="Streams">
              {streams.map((stream) => (
                <option key={stream.id} value={`stream:${stream.id}`}>
                  {stream.title || "Past broadcast"} ·{" "}
                  {new Date(stream.started_at).toLocaleString()}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      {typeof result === "string" ? <p role="status">{result}</p> : <Counted {...result} />}
    </>
  );
}

function Counted({ figures, from, to }: { figures: Figures; from: number; to: number }) {
  const none = gone(figures, to);
  if (none) return <p role="status">{none}</p>;
  const people = rows(figures);
  return (
    <>
      {gaps(figures, from).map((note) => (
        <p key={note} role="status">
          {note}
        </p>
      ))}
      <dl className="stat-tiles">
        {columns.map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>{figures.total[key].toLocaleString("en")}</dd>
          </div>
        ))}
        <div>
          <dt>Terms added</dt>
          <dd>Not recorded</dd>
        </div>
      </dl>
      <p className="quiet">
        The log notes that screening rules changed, not which terms were added, so those changes
        count as setting changes.
      </p>
      {people.length === 0 ? (
        <p>No moderation to show for this time.</p>
      ) : (
        <div className="figures-table">
          <table className="moments" aria-label="Actions by moderator">
            <thead>
              <tr>
                <th scope="col">Moderator</th>
                {columns.map(([key, label]) => (
                  <th key={key} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {people.map((person) => (
                <tr key={person.id}>
                  <th scope="row">{person.name}</th>
                  {columns.map(([key]) => (
                    <td key={key}>{person[key].toLocaleString("en")}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
