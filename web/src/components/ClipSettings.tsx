// The producer desk's say over who may clip the channel (#788). controld checks each clip; see
// control/README.md (Clips).

import { useEffect, useState } from "react";
import { api } from "../account-api.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

interface Settings {
  enabled: boolean;
  who: string;
  follow_days: number;
}

const path = "/api/channel/clip-settings";

export function ClipSettings() {
  // Undefined until loaded: saving before that would overwrite the stored choice.
  const [settings, setSettings] = useState<Settings>();
  const [saved, setSaved] = useState(false);
  const [error, attempt] = useAttempt();

  useEffect(() => {
    let current = true;
    void attempt(async () => {
      const stored = await api<Settings>("GET", path);
      if (current) setSettings(stored);
    });
    return () => {
      current = false;
    };
  }, [attempt]);

  const change = (patch: Partial<Settings>) => {
    setSaved(false);
    setSettings((before) => before && { ...before, ...patch });
  };

  return (
    <section className="panel" aria-labelledby="clip-settings-title">
      <h2 id="clip-settings-title">Who can clip</h2>
      {settings && (
        <form
          className="channel-info-form"
          aria-label="Who can clip"
          onSubmit={(event) => {
            event.preventDefault();
            setSaved(false);
            void attempt(async () => {
              setSettings(await api<Settings>("PUT", path, settings));
              setSaved(true);
            });
          }}
        >
          <label>
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(event) => change({ enabled: event.currentTarget.checked })}
            />
            Let viewers clip this channel
          </label>
          {settings.enabled && (
            <label>
              Allowed to clip
              <select
                value={settings.who}
                onChange={(event) => change({ who: event.currentTarget.value })}
              >
                <option value="everyone">Everyone signed in</option>
                <option value="followers">Followers</option>
                <option value="moderators">Moderators only</option>
              </select>
              <span className="hint">
                You and your moderators can always clip while clips are on.
              </span>
            </label>
          )}
          {settings.enabled && settings.who === "followers" && (
            <label>
              Days they must have followed
              <input
                type="number"
                required
                min={0}
                max={3650}
                value={settings.follow_days}
                onChange={(event) => change({ follow_days: Number(event.currentTarget.value) })}
              />
              <span className="hint">0 lets any follower clip.</span>
            </label>
          )}
          <div className="actions">
            <button className="btn fill" type="submit">
              Save clip settings
            </button>
            <span className="quiet" aria-live="polite">
              {saved ? "Saved" : ""}
            </span>
          </div>
        </form>
      )}
      <FormError message={error} />
    </section>
  );
}
