// The viewer's preferences (#264): theme, default quality, captions, theater mode and mature
// streams. They are kept in this browser, so the panel shows for everyone, signed in or not, and
// each applies on the next page load (the theme at once).

import { useEffect, useState } from "react";
import { getFollowAlerts, setFollowAlerts } from "../follow-alerts.ts";
import {
  getCaptions,
  getMature,
  getQuality,
  getTheater,
  type MatureChoice,
  matureChoices,
  type QualityChoice,
  qualityChoices,
  setCaptions,
  setMature,
  setQuality,
  setTheater,
} from "../preferences.ts";
import { choose, storedChoice, type ThemeChoice, themeChoices } from "../theme.ts";

const themeLabels: Record<ThemeChoice, string> = {
  system: "Follow the browser",
  light: "Light",
  dark: "Dark",
  violet: "Violet",
};
const matureLabels: Record<MatureChoice, string> = {
  ask: "Ask before a mature stream plays",
  show: "Play mature streams without asking",
  hide: "Hide mature streams from browse and search",
};

export function Preferences() {
  const [theme, setTheme] = useState(storedChoice);
  const [quality, setQualityState] = useState(getQuality);
  const [captions, setCaptionsState] = useState(getCaptions);
  const [theater, setTheaterState] = useState(getTheater);
  const [mature, setMatureState] = useState(getMature);
  const [showName, setShowName] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [alertError, setAlertError] = useState("");

  useEffect(() => {
    let current = true;
    void getFollowAlerts()
      .then(({ show_name }) => {
        if (current) setShowName(show_name);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);

  return (
    <section className="panel" aria-labelledby="preferences-title">
      <h2 id="preferences-title">Viewing preferences</h2>
      <p>Kept in this browser. Changes apply the next time a page loads.</p>
      <label>
        Colour theme
        <select
          value={theme}
          onChange={(event) => {
            const next = event.currentTarget.value as ThemeChoice;
            choose(next);
            setTheme(next);
          }}
        >
          {themeChoices.map((option) => (
            <option key={option} value={option}>
              {themeLabels[option]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Starting quality
        <select
          value={quality}
          onChange={(event) => {
            const next = event.currentTarget.value as QualityChoice;
            setQuality(next);
            setQualityState(next);
          }}
        >
          {qualityChoices.map((option) => (
            <option key={option} value={option}>
              {option === "auto" ? "Auto" : `Up to ${option}p`}
            </option>
          ))}
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={captions}
          onChange={(event) => {
            setCaptions(event.currentTarget.checked);
            setCaptionsState(event.currentTarget.checked);
          }}
        />
        Show captions when a stream has them
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={theater}
          onChange={(event) => {
            setTheater(event.currentTarget.checked);
            setTheaterState(event.currentTarget.checked);
          }}
        />
        Start the watch page in theater mode
      </label>
      <label>
        Mature streams
        <select
          value={mature}
          onChange={(event) => {
            const next = event.currentTarget.value as MatureChoice;
            setMature(next);
            setMatureState(next);
          }}
        >
          {matureChoices.map((option) => (
            <option key={option} value={option}>
              {matureLabels[option]}
            </option>
          ))}
        </select>
      </label>
      {showName !== undefined && (
        <>
          <h3>Account privacy</h3>
          <p>
            In alerts this applies to follows you make from now on. In a streamer’s follower list it
            applies at once.
          </p>
          <label className="check">
            <input
              type="checkbox"
              disabled={saving}
              checked={showName}
              onChange={(event) => {
                const next = event.currentTarget.checked;
                setSaving(true);
                setShowName(next);
                setAlertError("");
                void setFollowAlerts(next)
                  .catch(() => {
                    setShowName(!next);
                    setAlertError("Could not save your alert-name choice.");
                  })
                  .finally(() => setSaving(false));
              }}
            />
            Show my name in stream alerts and follower lists when I follow a channel
          </label>
          {alertError && <p role="alert">{alertError}</p>}
        </>
      )}
    </section>
  );
}
