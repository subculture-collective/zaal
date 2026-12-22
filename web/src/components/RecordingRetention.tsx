// How long the channel keeps its past broadcasts (#786), above the recordings it applies to,
// each of which says when it goes.

import { useState } from "react";
import { type Retention, retentionChoices } from "../retention.ts";

export function RecordingRetention({
  retention,
  busy,
  onSave,
}: {
  retention: Retention;
  busy: boolean;
  onSave: (days: number) => void;
}) {
  const [days, setDays] = useState(retention.days);
  return (
    <form
      aria-label="How long past broadcasts are kept"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(days);
      }}
    >
      <label>
        Keep past broadcasts
        <select value={days} onChange={(event) => setDays(Number(event.currentTarget.value))}>
          {retentionChoices.map((choice) => (
            <option key={choice.days} value={choice.days}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <p className="quiet">
        The platform removes every recording after {retention.platform_days} days, whatever you
        choose. Your limit leaves recordings with highlights alone, and a new one deletes nothing
        for 24 hours.
      </p>
      <button type="submit" className="btn" disabled={busy}>
        Save limit
      </button>
    </form>
  );
}
