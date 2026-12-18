import { useEffect, useState } from "react";
import { ApiError, api, messageOf } from "../account-api.ts";

const reasons = {
  watching: "Marked as watching",
  new: "Account under 24 hours old",
  first: "First message in this channel",
  held: "Held for review",
  reported: "Open chat report in this channel",
};
type Condition = keyof typeof reasons;
type Log = {
  conditions: Condition[];
  watching: string[];
  messages: {
    id: string;
    name: string;
    text: string;
    at: string;
    matched: Condition[];
    actions: { at: string; moderator: string; action: string }[];
  }[];
};

export function WatchLog({ channel }: { channel: string }) {
  const path = `/api/channels/${encodeURIComponent(channel)}/watch`;
  const [log, setLog] = useState<Log>();
  const [status, show] = useState("Loading watch log…");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api<Log>("GET", path).then(
      (data) => {
        if (live) {
          setLog(data);
          show("");
        }
      },
      (err) => {
        if (live) show(messageOf(err));
      },
    );
    return () => {
      live = false;
    };
  }, [path]);
  async function update(body?: object) {
    setBusy(true);
    try {
      setLog(await api<Log>(body ? "PUT" : "GET", path, body));
      show(body ? "Watch settings saved." : "Watch log refreshed.");
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 400)) setLog(undefined);
      show(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="console">
      <div>
        <h2>Watch log for {channel}</h2>
        <p>
          Shows the latest 100 matches. Messages expire after 30 days unless attached to a flag.
        </p>
        <button type="button" disabled={busy} onClick={() => update()}>
          Refresh watch log
        </button>
        <p aria-live="polite">{status}</p>
        {log?.messages.length === 0 && <p>No matching messages.</p>}
        <ul aria-label="Watched messages">
          {log?.messages.map((m) => (
            <li key={m.id}>
              <strong>{m.name}</strong> · {new Date(m.at).toLocaleString()}
              <p>{m.text}</p>
              <p className="quiet">{m.matched.map((key) => reasons[key]).join(" · ")}</p>
              {m.actions.map((a) => (
                <p key={`${a.at}-${a.action}-${a.moderator}`}>
                  {new Date(a.at).toLocaleString()} · {a.moderator} · {a.action}
                </p>
              ))}
            </li>
          ))}
        </ul>
      </div>
      {log && (
        <div>
          <h2>What to log</h2>
          <form
            key={log.conditions.join(",")}
            onSubmit={(e) => {
              e.preventDefault();
              void update({ conditions: new FormData(e.currentTarget).getAll("condition") });
            }}
          >
            {Object.entries(reasons).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  name="condition"
                  value={key}
                  defaultChecked={log.conditions.includes(key as Condition)}
                />{" "}
                {label}
              </label>
            ))}
            <button disabled={busy} type="submit">
              Save conditions
            </button>
          </form>
          <h3>Watching</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void update({ watch: new FormData(e.currentTarget).get("name") });
            }}
          >
            <label>
              Account name <input name="name" required />
            </label>
            <button type="submit" disabled={busy}>
              Watch account
            </button>
          </form>
          <ul>
            {log.watching.map((name) => (
              <li key={name}>
                {name}{" "}
                <button type="button" disabled={busy} onClick={() => update({ remove: name })}>
                  Stop watching {name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
