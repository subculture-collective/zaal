import { useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { channelOf } from "../channel.ts";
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
        setState((old) => old && { ...old, pending: null });
      }
    }, 250);
    return () => clearInterval(timer);
  }, [pending]);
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
  const others = rows?.filter((row) => row.broadcast !== broadcast);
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
                Raid target
                <select value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">Choose a live channel</option>
                  {others?.map((row) => (
                    <option key={row.broadcast} value={channelOf(row.broadcast)}>
                      {row.name}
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
      <p role="status">{message}</p>
    </section>
  );
}
