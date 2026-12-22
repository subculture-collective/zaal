// The producer desk's "where viewers came from": counts by source over the latest streams, then
// each stream's. Counts only; see control/README.md#broadcast-history.

import { useEffect, useState } from "react";
import { api } from "../account-api.ts";
import type { Source } from "../entry.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

interface Count {
  source: Source;
  domain?: string;
  viewers: number;
}

interface Sources {
  total: Count[];
  streams: { title: string; started_at: string; sources: Count[] }[];
}

const names: Record<Source, string> = {
  home: "Home",
  browse: "Browse",
  following: "Following",
  reminder: "Go-live reminder",
  raid: "Raid",
  link: "Shared link or address",
  zaal: "Elsewhere on Zaal",
  outside: "Another site",
};

export function StreamSources() {
  const [data, setData] = useState<Sources>();
  const [error, attempt] = useAttempt();
  useEffect(() => {
    void attempt(async () => {
      setData(await api<Sources>("GET", "/api/channel/sources"));
    });
  }, [attempt]);

  return (
    <section aria-labelledby="sources-title">
      <h2 id="sources-title">Where viewers came from</h2>
      <p className="quiet">New viewers of your latest 10 streams.</p>
      {!data && !error && <p>Loading sources…</p>}
      {data && data.total.length === 0 && <p>No viewers counted yet.</p>}
      {data && data.total.length > 0 && (
        <>
          <Counts label="All these streams" counts={data.total} />
          {data.streams.map((stream) => {
            const name = `${stream.title || "Untitled stream"} · ${new Date(stream.started_at).toLocaleString()}`;
            return (
              stream.sources.length > 0 && (
                <details key={stream.started_at}>
                  <summary>{name}</summary>
                  <Counts label={name} counts={stream.sources} />
                </details>
              )
            );
          })}
        </>
      )}
      <FormError message={error} />
    </section>
  );
}

function Counts({ label, counts }: { label: string; counts: Count[] }) {
  return (
    <table className="playback" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">Source</th>
          <th scope="col">Viewers</th>
        </tr>
      </thead>
      <tbody>
        {counts.map((count) => (
          <tr key={`${count.source} ${count.domain ?? ""}`}>
            <th scope="row">{count.domain ?? names[count.source]}</th>
            <td>{count.viewers}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
