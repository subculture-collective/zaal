import { useCallback, useEffect, useState } from "react";
import { useFollows } from "./useFollows.ts";

type Calendar = {
  streams: { id: string; starts_at: string }[];
  enabled: boolean;
};

export function Schedule({ name, owner }: { name: string; owner: boolean }) {
  const [{ channels }] = useFollows();
  const following = channels.some((c) => c.name.toLowerCase() === name);
  const [calendar, setCalendar] = useState<Calendar>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const base = `/api/channels/${encodeURIComponent(name)}`;
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`${base}/schedule`, { signal });
        if (res.status === 404) return;
        if (!res.ok) throw new Error();
        setCalendar(await res.json());
      } catch {
        if (!signal?.aborted) setError("Could not load the schedule.");
      }
    },
    [base],
  );
  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    const timer = setInterval(() => load(abort.signal), 60000);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [load]);
  async function change(method: string, path: string, starts?: string) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(base + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: starts ? JSON.stringify({ starts_at: new Date(starts).toISOString() }) : undefined,
      });
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setError(
        starts
          ? "Choose a future time that is not already listed. Up to 50 streams can be scheduled."
          : "Could not update the schedule.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (!owner && !following && !calendar?.streams.length && !error) return null;
  return (
    <section className="channel-row" aria-label="Stream schedule">
      <h2>Stream schedule</h2>
      {error && <p role="alert">{error}</p>}
      {calendar?.streams.length === 0 && <p>No upcoming streams.</p>}
      {calendar?.streams.map((s) => (
        <p key={s.id}>
          <time dateTime={s.starts_at}>
            {new Date(s.starts_at).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "long",
            })}
          </time>{" "}
          {owner && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => change("DELETE", `/schedule/${s.id}`)}
            >
              Cancel stream
            </button>
          )}
        </p>
      ))}
      {owner && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void change("POST", "/schedule", String(new FormData(e.currentTarget).get("start")));
          }}
        >
          <label>
            Start time ({Intl.DateTimeFormat().resolvedOptions().timeZone}){" "}
            <input name="start" type="datetime-local" required />
          </label>{" "}
          <button className="btn" disabled={busy} type="submit">
            Schedule stream
          </button>
        </form>
      )}
      {following && calendar && (
        <label>
          <input
            type="checkbox"
            checked={calendar.enabled}
            disabled={busy}
            onChange={(e) => change(e.target.checked ? "PUT" : "DELETE", "/reminders")}
          />{" "}
          Remind me in the bell 10 minutes before each stream
        </label>
      )}
    </section>
  );
}
