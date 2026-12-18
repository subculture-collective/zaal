import { useCallback, useEffect, useState } from "react";
import type { ChatRoom } from "../../chat/room.ts";

interface Tools {
  counters: Record<string, number>;
  quotes: Record<string, string>;
  timers: Record<
    string,
    { text: string; seconds: number; minimum: number; zone?: string; weekly?: boolean; due: string }
  >;
}

export function ChannelTools({ room }: { room: ChatRoom }) {
  const [tools, setTools] = useState<Tools>();
  const [kind, setKind] = useState("timer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(
    async (action: string, name = "", extra: Record<string, string | number> = {}) => {
      setBusy(true);
      setError("");
      try {
        setTools(await room.tools({ action, name, ...extra }));
      } catch (e) {
        setError(
          e && typeof e === "object" && "message" in e
            ? String(e.message)
            : "Could not update channel tools",
        );
      } finally {
        setBusy(false);
      }
    },
    [room],
  );
  useEffect(() => {
    void run("list");
  }, [run]);
  return (
    <>
      <form
        className="channel-tools"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          void run(kind, String(data.get("name")), {
            text: String(data.get("text") ?? ""),
            local: String(data.get("local") ?? ""),
            zone: String(data.get("zone") ?? ""),
            seconds: Number(data.get("seconds")),
            minimum: Number(data.get("minimum")),
          });
        }}
      >
        <label>
          Type
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="timer">Timer</option>
            <option value="once">One-off announcement</option>
            <option value="weekly">Weekly announcement</option>
            <option value="counter">Counter</option>
            <option value="quote">Quote</option>
          </select>
        </label>
        <label>
          Name
          <input type="text" name="name" required maxLength={32} pattern="[A-Za-z0-9\-]+" />
        </label>
        {kind !== "counter" && (
          <label>
            Chat text
            <input type="text" name="text" required />
          </label>
        )}
        {(kind === "once" || kind === "weekly") && (
          <>
            <label>
              First post
              <input type="datetime-local" required name="local" />
            </label>
            <label>
              Time zone
              <input
                type="text"
                required
                name="zone"
                defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone}
              />
            </label>
            <p className="chat-settings-hint">
              Use a time zone like America/Chicago. All timers share one post per minute.
            </p>
          </>
        )}
        {kind === "timer" && (
          <>
            <label>
              Interval (seconds)
              <input type="number" name="seconds" required min={1} max={86400} defaultValue={300} />
            </label>
            <label>
              Minimum messages
              <input type="number" name="minimum" required min={1} max={10000} defaultValue={5} />
            </label>
            <p className="chat-settings-hint">
              Timers post on a new message once both limits are met. All timers share one post per
              minute.
            </p>
          </>
        )}
        <button type="submit" disabled={busy || !tools}>
          {kind === "counter" ? "Create or reset counter" : `Save ${kind}`}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {tools &&
        (["Timer", "Counter", "Quote"] as const).map((type) => {
          const entries =
            type === "Timer" ? tools.timers : type === "Counter" ? tools.counters : tools.quotes;
          return Object.entries(entries).map(([name, value]) => (
            <div className="channel-tools" key={type + name}>
              <strong>
                {type} · {name}
              </strong>
              <span>
                {typeof value === "object"
                  ? value.zone
                    ? `${value.text} · ${value.weekly ? "Weekly" : "Once"} · ${new Date(value.due).toLocaleString(undefined, { timeZone: value.zone })} ${value.zone}`
                    : `${value.text} · ${value.seconds}s · ${value.minimum} messages`
                  : value}
              </span>
              <div className="chat-settings-user">
                {type === "Counter" && (
                  <button type="button" disabled={busy} onClick={() => run("increment", name)}>
                    +1
                  </button>
                )}
                {type !== "Timer" && (
                  <button type="button" disabled={busy} onClick={() => run(`post${type}`, name)}>
                    Post
                  </button>
                )}
                <button type="button" disabled={busy} onClick={() => run(`remove${type}`, name)}>
                  Remove
                </button>
              </div>
            </div>
          ));
        })}
    </>
  );
}
