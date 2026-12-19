import { useEffect, useState } from "react";
import { api, fields, messageOf } from "../account-api.ts";
import { entryCommand, entryTerms, type Giveaway } from "./Giveaway.tsx";

interface HistoryItem extends Giveaway {
  entries: number;
  rounds: number;
  remaining: boolean;
  retained: boolean;
  draws: { round: number; seed: string; at: string; names: string[] }[];
}

export function GiveawayDesk({ channel }: { channel: string }) {
  const path = `/api/giveaways/${encodeURIComponent(channel)}`;
  const [records, setRecords] = useState<HistoryItem[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const list = await api<HistoryItem[]>("GET", `${path}/history`);
        if (stopped) return;
        setRecords(list);
        if (list[0]?.rounds === 0) timer = setTimeout(refresh, 2000);
      } catch (e) {
        if (!stopped) setError(messageOf(e));
      }
    }
    if (!busy) void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path, busy]);

  async function submit(url: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await api("POST", url, body);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  const open = records?.[0]?.rounds === 0 ? records[0] : null;
  return (
    <section>
      <h2>Giveaways</h2>
      <p>The streamer provides every prize. Entry never needs money.</p>
      {open ? (
        <div>
          <strong>{open.prize}</strong>
          <p>
            {open.entries} entered · {open.winners} to win · Closes at{" "}
            {new Date(open.ends_at).toLocaleTimeString()}
          </p>
          <p>
            {entryTerms(open)} · <code>{entryCommand(open)}</code>
          </p>
        </div>
      ) : (
        records && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const d = fields(e.currentTarget);
              void submit(path, {
                prize: d.prize,
                keyword: d.keyword,
                seconds: Number(d.seconds),
                winners: Number(d.winners),
                days: Number(d.days),
                minutes: Number(d.minutes),
                cost: Number(d.cost),
              });
            }}
          >
            <fieldset disabled={busy}>
              <label>
                Prize description
                <input required name="prize" maxLength={160} />
              </label>
              <label>
                Entry keyword
                <input required name="keyword" defaultValue="!enter" maxLength={33} />
              </label>
              <div className="field-row">
                <label>
                  Giveaway duration in seconds
                  <input
                    required
                    type="number"
                    name="seconds"
                    min={15}
                    max={3600}
                    defaultValue={60}
                  />
                </label>
                <label>
                  Number of winners
                  <input required type="number" name="winners" min={1} max={50} defaultValue={1} />
                </label>
              </div>
              <p>Set a requirement to zero to skip it.</p>
              <div className="field-row">
                <label>
                  Days following
                  <input required type="number" name="days" min={0} max={36500} defaultValue={0} />
                </label>
                <label>
                  Minutes watched live
                  <input
                    required
                    type="number"
                    name="minutes"
                    min={0}
                    max={2147483647}
                    defaultValue={0}
                  />
                </label>
                <label>
                  Channel points per entry
                  <input
                    required
                    type="number"
                    name="cost"
                    min={0}
                    max={2147483647}
                    defaultValue={0}
                  />
                </label>
              </div>
              <button type="submit" className="btn fill">
                Start giveaway
              </button>
            </fieldset>
          </form>
        )
      )}
      {error && <p role="alert">{error}</p>}
      {records?.some((g) => g.rounds > 0) && (
        <>
          <h3>Recent draws</h3>
          <ul>
            {records
              .filter((g) => g.rounds > 0)
              .map((g) => (
                <li key={g.id}>
                  <strong>{g.prize}</strong> ·{" "}
                  {g.retained ? `${g.entries} entered` : "Entries expired"}
                  {g.draws.map((d) => (
                    <div key={d.round}>
                      <p>
                        Draw {d.round} · {d.names.join(", ") || "No entries"}
                      </p>
                      <details>
                        <summary>Seed and time</summary>
                        <time dateTime={d.at}>{new Date(d.at).toLocaleString()}</time>
                        <br />
                        <code>{d.seed}</code>
                      </details>
                    </div>
                  ))}
                  {g.retained && g.remaining && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => void submit(`${path}/${g.id}/reroll`, { round: g.rounds })}
                    >
                      Reroll from remaining entries
                    </button>
                  )}
                </li>
              ))}
          </ul>
        </>
      )}
    </section>
  );
}
