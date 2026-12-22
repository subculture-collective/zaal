// The dashboard's highlights (#784), under the recordings they are cut from: each plays where
// it is and can be removed. They are saved from a recording's own page.

import { useCallback, useEffect, useState } from "react";
import { api } from "../account-api.ts";
import { channelHighlights, type Highlight, highlightPage } from "../highlights.ts";
import { formatDuration } from "../past.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

/**
 * `after` is what the list of recordings last read: deleting one takes its highlights. `onRemove`
 * follows a removal, which can change when the recording goes.
 */
export function DeskHighlights({
  broadcast,
  after,
  onRemove,
}: {
  broadcast: string;
  after: unknown;
  onRemove: () => void;
}) {
  const [highlights, setHighlights] = useState<Highlight[]>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadError, attemptLoad] = useAttempt();
  const [error, attempt] = useAttempt();
  const load = useCallback(
    () =>
      attemptLoad(async () => {
        setHighlights(await channelHighlights(broadcast, { hidden: true }));
      }),
    [attemptLoad, broadcast],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `after` asks for another read.
  useEffect(() => {
    void load();
  }, [load, after]);

  async function remove(highlight: Highlight) {
    setBusy(true);
    setStatus("");
    await attempt(async () => {
      await api("DELETE", `/api/highlights/${encodeURIComponent(highlight.id)}`);
      setStatus("Highlight removed.");
      await load();
      onRemove();
    });
    setBusy(false);
  }

  return (
    <>
      <h3 id="highlights-title">Highlights</h3>
      <p className="quiet">
        Open a recording to save up to 2 hours of it under a title. A highlight goes when its
        recording does.
      </p>
      {highlights?.length === 0 && <p>No highlights yet.</p>}
      {highlights && highlights.length > 0 && (
        <ul aria-labelledby="highlights-title">
          {highlights.map((highlight) => (
            <li key={highlight.id}>
              <div>
                <a href={highlightPage(highlight)}>{highlight.title}</a>
                {highlight.hidden && <strong className="recording-hidden">Hidden</strong>}
                <p className="quiet">{formatDuration(highlight.end_ms - highlight.start_ms)}</p>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  aria-label={`Remove the highlight ${highlight.title}`}
                  onClick={() => remove(highlight)}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p role="status">{status}</p>
      <FormError message={error ?? loadError} />
    </>
  );
}
