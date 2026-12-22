// Under a recording, its channel's streamer keeps a stretch of it as a highlight (#784): the
// times are typed, or taken from where the recording is playing. controld checks who asks.

import { type FormEvent, useEffect, useState } from "react";
import { api } from "../../account-api.ts";
import { channelOf } from "../../emotes.ts";
import { parseTime, rangeProblem } from "../../highlights.ts";
import { formatDuration } from "../../past.ts";
import { watchViewer } from "../../viewer.ts";
import { FormError, useAttempt } from "../useAttempt.tsx";

export function SaveHighlight({
  broadcast,
  recording,
  video,
}: {
  broadcast: string;
  recording: string;
  video: () => HTMLVideoElement | null;
}) {
  const channel = broadcast.replace(/\.hang$/, "");
  const [owner, setOwner] = useState(false);
  useEffect(
    () =>
      watchViewer((user) =>
        setOwner(
          user !== null &&
            (user.role === "streamer" || user.role === "admin") &&
            channelOf(user.name) === channel,
        ),
      ),
    [channel],
  );
  const [title, setTitle] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [error, attempt] = useAttempt();
  if (!owner) return null;

  async function save(event: FormEvent) {
    event.preventDefault();
    const from = parseTime(start);
    const to = parseTime(end);
    const wrong = rangeProblem(from, to);
    setProblem(wrong);
    setStatus("");
    if (wrong || from === undefined || to === undefined) return;
    setSaving(true);
    await attempt(async () => {
      await api("POST", "/api/highlights", {
        broadcast,
        recording,
        title,
        start_ms: from * 1000,
        end_ms: to * 1000,
      });
      setTitle("");
      setStart("");
      setEnd("");
      setStatus("Highlight saved to your videos.");
    });
    setSaving(false);
  }

  const time = (label: string, value: string, set: (next: string) => void) => (
    <div className="highlight-time">
      <label>
        {label}
        <input required inputMode="numeric" value={value} onChange={(e) => set(e.target.value)} />
      </label>
      <button
        type="button"
        className="btn"
        aria-label={`Use the current time as the ${label.toLowerCase()}`}
        onClick={() => {
          const element = video();
          // formatDuration rounds; a highlight starts and ends on whole seconds.
          if (element) set(formatDuration(Math.floor(element.currentTime) * 1000));
        }}
      >
        Use current time
      </button>
    </div>
  );

  return (
    <details className="save-highlight">
      <summary>Save a highlight</summary>
      <p className="quiet">
        Keep up to 2 hours of this broadcast on your videos tab. It goes when the recording does.
      </p>
      <form aria-label="Save a highlight" onSubmit={save}>
        <label>
          Title
          <input
            required
            maxLength={140}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        {time("Start", start, setStart)}
        {time("End", end, setEnd)}
        <button type="submit" className="btn fill" disabled={saving}>
          Save highlight
        </button>
      </form>
      <p role="status">{status}</p>
      <FormError message={problem || error} />
    </details>
  );
}
