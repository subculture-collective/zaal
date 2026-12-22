// The producer desk's markers: moments of the stream under way, which become chapters on its
// recording. The streamer and the channel's moderators add them.

import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { api } from "../account-api.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

interface Session {
  live: boolean;
  markers: { at: string; description: string }[];
}

// Markers others added, and the stream starting or ending, show within this.
const refreshMs = 15_000;

export function Markers({ channel }: { channel: string }) {
  const title = useId();
  const [session, setSession] = useState<Session>();
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadError, attemptLoad] = useAttempt();
  const [error, attempt] = useAttempt();
  const load = useCallback(
    () =>
      attemptLoad(async () => {
        const query = new URLSearchParams({ channel });
        setSession(await api<Session>("GET", `/api/channel/markers?${query}`));
      }),
    [attemptLoad, channel],
  );
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), refreshMs);
    return () => clearInterval(timer);
  }, [load]);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setStatus("");
    await attempt(async () => {
      await api("POST", "/api/channel/markers", { channel, description });
      setDescription("");
      setStatus("Marker added.");
      await load();
    });
    setSaving(false);
  }

  return (
    <section aria-labelledby={title}>
      <h2 id={title}>Markers</h2>
      <p className="quiet">Mark a moment to find it again as a chapter of the recording.</p>
      <form aria-label="Markers" onSubmit={add}>
        <label>
          Description (optional)
          <input
            maxLength={140}
            value={description}
            disabled={saving}
            onChange={(event) => {
              setStatus("");
              setDescription(event.target.value);
            }}
          />
        </label>
        <button className="btn fill" type="submit" disabled={saving || !session?.live}>
          Add marker
        </button>
      </form>
      {session && !session.live && <p>You can add markers while the stream is live.</p>}
      {session?.live && session.markers.length === 0 && <p>No markers in this stream yet.</p>}
      {session && session.markers.length > 0 && (
        <ul aria-label="This stream's markers">
          {session.markers.map((marker) => (
            <li key={`${marker.at} ${marker.description}`}>
              <time dateTime={marker.at}>{new Date(marker.at).toLocaleTimeString()}</time> ·{" "}
              {marker.description}
            </li>
          ))}
        </ul>
      )}
      <p role="status">{status}</p>
      <FormError message={error ?? loadError} />
    </section>
  );
}
