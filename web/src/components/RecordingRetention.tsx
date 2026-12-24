// How long the channel keeps its past broadcasts (#786), above the recordings it applies to,
// each of which says when it goes, and whether an email comes before that (#898).

import { useState } from "react";
import { type Retention, retentionChoices } from "../retention.ts";

export function RecordingRetention({
  retention,
  busy,
  onSave,
}: {
  retention: Retention;
  busy: boolean;
  onSave: (choice: { days: number; warn: boolean }) => void;
}) {
  const [days, setDays] = useState(retention.days);
  const [warn, setWarn] = useState(retention.warn);
  return (
    <form
      aria-label="How long past broadcasts are kept"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ days, warn });
      }}
    >
      <label>
        Keep past broadcasts
        <select value={days} onChange={(event) => setDays(Number(event.currentTarget.value))}>
          {retentionChoices.map((choice) => (
            <option key={choice} value={choice}>
              {choice} days
            </option>
          ))}
        </select>
      </label>
      <p className="quiet">
        The platform removes every recording after {retention.platform_days} days, whatever you
        choose. Your limit leaves recordings with highlights alone, and a new one deletes nothing
        for 24 hours.
      </p>
      <label>
        <input
          type="checkbox"
          checked={warn}
          onChange={(event) => setWarn(event.currentTarget.checked)}
        />{" "}
        Email me before recordings are deleted
      </label>
      <button type="submit" className="btn" disabled={busy}>
        Save
      </button>
    </form>
  );
}
