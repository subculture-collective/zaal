import { useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { channelOf } from "../channel.ts";
import { useRaidLog } from "./RaidLog.tsx";
import { useLiveChannels } from "./watch/useLiveChannels.ts";

interface Countdown {
  target: string;
  at: string;
}
interface Settings {
  accept: string;
  pending: Countdown | null;
}
const path = "/api/channel/raid";

export function Raids({ broadcast }: { broadcast: string }) {
  const { channels, refresh, details } = useRaidLog();
  const [filter, setFilter] = useState("");
  const rows = useLiveChannels();
  const [state, setState] = useState<Settings>();
  const [target, setTarget] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    void api<Settings>("GET", path).then(setState, (error) => setMessage(messageOf(error)));
  }, []);
  const pending = state?.pending;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() > Date.parse(pending.at) + 500) {
        clearInterval(timer);
        void refresh();
        setState((old) => old && { ...old, pending: null });
      }
    }, 250);
    return () => clearInterval(timer);
  }, [pending, refresh]);
  async function change(method: string, suffix = "", accept?: string) {
    if (!state) return;
    setBusy(true);
    setMessage("");
    try {
      const data = await api<Countdown>(method, path + suffix);
      setNow(Date.now());
      if (accept) setState({ ...state, accept });
      else setState({ ...state, pending: method === "POST" ? data : null });
    } catch (error) {
      setMessage(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  const peers = new Map(channels.map((p) => [p.name, p]));
  const tags = [...new Set(channels.flatMap((p) => p.tags))].sort();
  const others = rows?.filter((row) => {
    const peer = peers.get(channelOf(row.broadcast));
    return (
      row.broadcast !== broadcast &&
      (!filter || (filter === "*" ? !!peer : peer?.tags.includes(filter.slice(4))))
    );
  });
  return (
    <section>
      <h2>Raids</h2>
      {state && (
        <>
          <label>
            Accept raids from
            <select
              disabled={busy}
              value={state.accept}
              onChange={(e) => void change("PUT", `/settings/${e.target.value}`, e.target.value)}
            >
              <option value="all">Everyone</option>
              <option value="following">Channels I follow</option>
              <option value="none">Nobody</option>
            </select>
          </label>
          {pending ? (
            <>
              <p role="timer">
                Raiding {pending.target} in{" "}
                {Math.max(0, Math.ceil((Date.parse(pending.at) - now) / 1000))} s
              </p>
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => void change("DELETE")}
              >
                Cancel raid
              </button>
            </>
          ) : (
            <>
              <label>
                Raid history filter
                <select
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setTarget("");
                  }}
                >
                  <option value="">All live channels</option>
                  <option value="*">Previous raid partners</option>
                  {tags.map((tag) => (
                    <option key={tag} value={`tag:${tag}`}>
                      {tag}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Raid target
                <select value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">Choose a live channel</option>
                  {others?.map((row) => (
                    <option key={row.broadcast} value={channelOf(row.broadcast)}>
                      {row.name}
                      {peers.has(channelOf(row.broadcast)) &&
                        ` · last raid ${new Date(peers.get(channelOf(row.broadcast))?.last ?? "").toLocaleString()}`}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn"
                type="button"
                disabled={
                  busy ||
                  !rows?.some((row) => row.broadcast === broadcast) ||
                  !others?.some((row) => channelOf(row.broadcast) === target)
                }
                onClick={() => void change("POST", `/${target}`)}
              >
                Start 10-second raid
              </button>
            </>
          )}
        </>
      )}
      {state && details}
      <p role="status">{message}</p>
    </section>
  );
}
