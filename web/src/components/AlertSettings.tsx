import { type FormEvent, useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { type AlertKind, alertKinds, type AlertSettings as Settings } from "../alert-settings.ts";
import { AlertFile } from "./AlertFile.tsx";

const path = "/api/channel/alerts";

// Each type's name, the wording an empty message gives, and what its placeholders say.
const types: Record<AlertKind, { label: string; standard: string; hint: string }> = {
  follow: { label: "New follower", standard: "{name} followed", hint: "{name} is the follower." },
  raid: {
    label: "Incoming raid",
    standard: "Raid from {name} with {amount} viewers",
    hint: "{name} is the raiding channel, {amount} its viewers.",
  },
  redemption: {
    label: "Reward redemption",
    standard: "{name} redeemed the reward’s title",
    hint: "{name} is the viewer.",
  },
  clip: { label: "New clip", standard: "New clip", hint: "" },
  poll: {
    label: "Poll result",
    standard: "{name} won the poll with {amount} votes",
    hint: "{name} is the winning choice, {amount} its votes.",
  },
  goal: {
    label: "Goal reached",
    standard: "Goal of {amount} reached",
    hint: "{amount} is the goal’s target.",
  },
};

/** What the paired alerts source shows for each type of event, and for how long. */
export function AlertSettings() {
  const [settings, setSettings] = useState<Settings>();
  const [message, setMessage] = useState("Loading alert settings…");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<{ alerts?: Settings }>("GET", path).then(
      (data) => {
        setSettings(data.alerts);
        setMessage(data.alerts ? "" : "Could not load alert settings. Reload to retry.");
      },
      () => setMessage("Could not load alert settings. Reload to retry."),
    );
  }, []);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings || busy) return;
    setBusy(true);
    setMessage("Saving…");
    try {
      const saved = await api<{ alerts: Settings }>("PUT", path, { alerts: settings });
      setSettings(saved.alerts);
      setMessage("Alert settings saved.");
    } catch (error) {
      setMessage(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-labelledby="alert-settings">
      <h2 id="alert-settings">Alert settings</h2>
      <p className="quiet">
        These change your paired alerts source. Leave a message blank for the standard wording. An
        image is a PNG, GIF or WebP up to 2 MB; a sound is an MP3 or Ogg up to 1 MB and 15 seconds,
        and stops when its alert leaves.
      </p>
      {settings && (
        <form onSubmit={save}>
          <fieldset disabled={busy}>
            {alertKinds.map((kind) => {
              const { label, standard, hint } = types[kind];
              const setting = settings[kind];
              // An upload ends after later edits, so build on the settings of that moment.
              const change = (part: Partial<typeof setting>) =>
                setSettings((now) => now && { ...now, [kind]: { ...now[kind], ...part } });
              return (
                <fieldset key={kind}>
                  <legend>{label}</legend>
                  <label>
                    <input
                      type="checkbox"
                      checked={setting.enabled}
                      onChange={(e) => change({ enabled: e.target.checked })}
                    />{" "}
                    Show
                  </label>
                  <label>
                    Seconds on screen
                    <input
                      type="number"
                      required
                      min={1}
                      max={99}
                      value={setting.seconds || ""}
                      onChange={(e) => change({ seconds: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    Message
                    <input
                      maxLength={160}
                      placeholder={standard}
                      value={setting.message}
                      onChange={(e) => change({ message: e.target.value })}
                    />
                  </label>
                  {hint && <p className="quiet">{hint}</p>}
                  <AlertFile slot="image" name={label} setting={setting} onChange={change} />
                  <AlertFile slot="sound" name={label} setting={setting} onChange={change} />
                </fieldset>
              );
            })}
            <button className="btn fill" type="submit">
              Save alert settings
            </button>
          </fieldset>
        </form>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
