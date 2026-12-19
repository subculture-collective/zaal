import { useEffect, useState, useSyncExternalStore } from "react";
import { getSettings, subscribeSettings } from "../../chat/settings.ts";
import { api, messageOf } from "../account-api.ts";
import "../styles/predictions.css";

type Pool = {
  id: string;
  question: string;
  seconds: number;
  limit: number;
  outcomes: string[];
  pools: number[];
};

export function ChatPrediction({ channel, moderator }: { channel: string; moderator: boolean }) {
  const { predictions } = useSyncExternalStore(subscribeSettings, getSettings);
  if (!predictions) return null;
  return <Predictions channel={channel} mode="chat" moderator={moderator} />;
}

export function Predictions({
  channel,
  mode,
  moderator = false,
}: {
  channel: string;
  mode: "desk" | "chat" | "source";
  moderator?: boolean;
}) {
  const path = `/api/channels/${encodeURIComponent(channel)}/prediction`;
  const [pool, setPool] = useState<Pool | null>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; id?: string }>();
  const [revision, refresh] = useState(0);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Read immediately after each action.
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let delay = 5000;
      try {
        const data = await api<Pool | null>("GET", path);
        if (!current) return;
        setFailed(false);
        setPool(data);
        if (data) delay = 2000;
      } catch {
        if (current) setFailed(true);
      }
      if (current) timer = setTimeout(load, delay);
    };
    void load();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path, revision]);
  const desk = mode === "desk";
  const source = mode === "source";
  if (!desk && (!pool || failed)) return null;
  const total = pool?.pools.reduce((sum, n) => sum + n, 0) ?? 0;
  async function submit(url: string, body: unknown, message: string) {
    setBusy(true);
    try {
      await api("POST", url, body);
      setNotice({ text: message, id: pool?.id });
      refresh((n) => n + 1);
    } catch (err) {
      setNotice({ text: messageOf(err), id: pool?.id });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="prediction" aria-label="Prediction">
      {desk && (
        <>
          <h2>Predictions</h2>
          {failed && <p>Could not refresh the prediction.</p>}
          {pool === null && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                void submit(
                  path,
                  {
                    question: data.get("question"),
                    outcomes: String(data.get("outcomes")).split("|"),
                    seconds: Number(data.get("seconds")),
                    limit: Number(data.get("limit")),
                  },
                  "Prediction opened.",
                );
              }}
            >
              <fieldset disabled={busy}>
                <label>
                  Prediction question
                  <input required maxLength={120} name="question" />
                </label>
                <label>
                  Outcomes (2–10 separated by |)
                  <input name="outcomes" required placeholder="Red | Blue" />
                </label>
                <div className="field-row">
                  <label>
                    Window in seconds
                    <input
                      type="number"
                      min={30}
                      max={1800}
                      defaultValue={60}
                      name="seconds"
                      required
                    />
                  </label>
                  <label>
                    Stake limit
                    <input type="number" min={1} max={2147483647} name="limit" required />
                  </label>
                </div>
                <button type="submit" className="btn fill">
                  Open prediction
                </button>
              </fieldset>
            </form>
          )}
        </>
      )}
      {pool && (
        <>
          <strong>{pool.question}</strong>
          <p>
            Pool of {total} points · {pool.seconds > 0 ? `${pool.seconds}s left` : "Betting closed"}
          </p>
          <ol>
            {pool.outcomes.map((name, i) => {
              const stake = pool.pools[i] ?? 0;
              return (
                <li key={name}>
                  {name} · {stake} pts · {stake ? `${(total / stake).toFixed(2)}×` : "No bets"}
                </li>
              );
            })}
          </ol>
          {mode === "chat" && moderator && (
            <a href={`/desk?predictions=${encodeURIComponent(channel)}`}>Manage prediction</a>
          )}
          {!source && !moderator && (desk ? pool.seconds === 0 : pool.seconds > 0) && (
            <form
              key={pool.id}
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                void submit(
                  `/api/predictions/${pool.id}/${desk ? "resolve" : "stake"}`,
                  { outcome: Number(data.get("outcome")), amount: Number(data.get("amount")) },
                  desk ? "Prediction resolved." : "Stake recorded.",
                );
              }}
            >
              <label>
                {desk ? "Winner" : "Outcome"}{" "}
                <select name="outcome" required defaultValue="">
                  <option value="" disabled>
                    Choose
                  </option>
                  {pool.outcomes.map((name, i) => (
                    <option key={name} value={i + 1}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {!desk && (
                <label>
                  Stake (18+, max {pool.limit}){" "}
                  <input name="amount" type="number" min={1} max={pool.limit} required />
                </label>
              )}
              <button disabled={busy} className="btn" type="submit">
                {desk ? "Resolve prediction" : "Stake points"}
              </button>
            </form>
          )}
          {desk && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void submit(
                  `/api/predictions/${pool.id}/cancel`,
                  {},
                  "Prediction cancelled. Stakes refunded.",
                )
              }
            >
              Cancel and refund
            </button>
          )}
        </>
      )}
      {notice && (desk || notice.id === pool?.id) && <p role="status">{notice.text}</p>}
      {desk && (
        <div className="desk-foot">
          <label>
            Prediction source URL
            <input
              readOnly
              value={`${location.origin}/prediction.html?channel=${encodeURIComponent(channel)}`}
              onFocus={(e) => e.target.select()}
            />
          </label>
        </div>
      )}
    </section>
  );
}
