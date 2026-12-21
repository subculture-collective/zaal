import { useCallback, useEffect, useState } from "react";
import { breakNotice, breakRange, type Vacation } from "../schedule-break.ts";
import { useFollows } from "./useFollows.ts";

type Calendar = {
  streams: { id: string; starts_at: string }[];
  enabled: boolean;
  vacation: Vacation | null;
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
  async function change(method: string, path: string, body?: object, failure?: string) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(base + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setError(failure ?? "Could not update the schedule.");
    } finally {
      setBusy(false);
    }
  }
  const vacation = calendar?.vacation;
  if (!owner && !following && !calendar?.streams.length && !vacation && !error) return null;
  return (
    <section className="channel-row" aria-label="Stream schedule">
      <h2>Stream schedule</h2>
      {error && <p role="alert">{error}</p>}
      {vacation && <p>{breakNotice(vacation)}</p>}
      {calendar?.streams.length === 0 && !vacation && <p>No upcoming streams.</p>}
      {calendar?.streams.map((s) => (
        <p key={s.id}>
          <time dateTime={s.starts_at}>
            {new Date(s.starts_at).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "long",
            })}
          </time>{" "}
          {/* Only the owner is sent the entries a break hides. */}
          {vacation &&
            s.starts_at >= vacation.starts_at &&
            s.starts_at < vacation.ends_at &&
            "(hidden during your break) "}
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
            const start = String(new FormData(e.currentTarget).get("start"));
            void change(
              "POST",
              "/schedule",
              { starts_at: new Date(start).toISOString() },
              "Choose a future time that is not already listed. Up to 50 streams can be scheduled.",
            );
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
      {owner && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            void change(
              "PUT",
              "/vacation",
              breakRange(String(form.get("first")), String(form.get("last"))),
              "Choose a last day that is today or later and not before the first day.",
            );
          }}
        >
          <label>
            Break from <input name="first" type="date" required />
          </label>{" "}
          <label>
            Last day of break <input name="last" type="date" required />
          </label>{" "}
          <button className="btn" disabled={busy} type="submit">
            {vacation ? "Change break" : "Set break"}
          </button>{" "}
          {vacation && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => change("DELETE", "/vacation")}
            >
              End break
            </button>
          )}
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
