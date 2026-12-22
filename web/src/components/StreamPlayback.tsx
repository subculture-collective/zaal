// The producer desk's playback figures: how the latest streams reached their viewers. They are
// the figures `controld qoe-report` prints, so they last only as long as the players' events.

import { useEffect, useState } from "react";
import { api } from "../account-api.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

interface Tier {
  tier: "stage" | "live" | "fallback";
  viewers: number;
  delay_p50_s: number | null;
  delay_p95_s: number | null;
  stalls_per_viewer_hour: number | null;
}

interface Stream {
  title: string;
  started_at: string;
  ended_at: string | null;
  expired: boolean;
  playback: { viewers: number; moq: number; hls: number; tiers: Tier[] } | null;
}

const tierNames = { stage: "Stage", live: "MoQ", fallback: "LL-HLS" };

const share = (part: number, whole: number) => `${((100 * part) / whole).toFixed(1)}%`;
const seconds = (value: number | null) => (value === null ? "–" : `${value.toFixed(2)} s`);

export function StreamPlayback() {
  const [streams, setStreams] = useState<Stream[]>();
  const [error, attempt] = useAttempt();
  useEffect(() => {
    void attempt(async () => {
      setStreams((await api<{ streams: Stream[] }>("GET", "/api/channel/playback")).streams);
    });
  }, [attempt]);

  return (
    <section aria-labelledby="playback-title">
      <h2 id="playback-title">Playback for your viewers</h2>
      <p className="quiet">
        Delay is how far behind live viewers watched: the median, and the 95th percentile.
      </p>
      {!streams && !error && <p>Loading playback figures…</p>}
      {streams?.length === 0 && <p>No streams yet.</p>}
      {streams?.map((stream) => (
        <Figures key={stream.started_at} stream={stream} />
      ))}
      <FormError message={error} />
    </section>
  );
}

function Figures({
  stream: { title, started_at, ended_at, expired, playback },
}: {
  stream: Stream;
}) {
  const started = new Date(started_at).toLocaleString();
  const name = `${title || "Untitled stream"} · ${started}`;
  return (
    <div>
      <h3>
        {name}
        {!ended_at && " · on air"}
      </h3>
      {expired ? (
        <p className="quiet">The playback data for this stream has expired.</p>
      ) : !playback?.viewers ? (
        <p className="quiet">No player sent any figures.</p>
      ) : (
        <>
          <p>
            {playback.viewers} viewers · {share(playback.moq, playback.viewers)} on MoQ ·{" "}
            {share(playback.hls, playback.viewers)} on LL-HLS
          </p>
          <table className="playback" aria-label={`Playback of ${name}`}>
            <thead>
              <tr>
                <th scope="col">Played on</th>
                <th scope="col">Median delay</th>
                <th scope="col">95th percentile</th>
                <th scope="col">Stalls per viewer-hour</th>
              </tr>
            </thead>
            <tbody>
              {playback.tiers.map((tier) => (
                <tr key={tier.tier}>
                  <th scope="row">{tierNames[tier.tier]}</th>
                  <td>{seconds(tier.delay_p50_s)}</td>
                  <td>{seconds(tier.delay_p95_s)}</td>
                  <td>{tier.stalls_per_viewer_hour?.toFixed(2) ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
