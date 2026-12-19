import { useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";

const endpoint = "/api/me/points";
const labels = {
  follow_bonus: "First follow",
  first_chat: "First chat message per stream",
  watch_award: "Five minutes of watching",
  hourly_cap: "Hourly limit for watching",
};
type Settings = Record<keyof typeof labels, number>;

export function PointSettings() {
  const [settings, setSettings] = useState<Settings>();
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    api<Settings>("GET", endpoint).then(
      (data) => {
        if (active) setSettings(data);
      },
      (err) => {
        if (active) setNotice(messageOf(err));
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return (
    <section className="panel">
      <h2>Channel points</h2>
      <p>Set a bonus to zero to turn it off.</p>
      {settings && (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            setSaving(true);
            try {
              await api(
                "PUT",
                endpoint,
                Object.fromEntries(Array.from(data, ([key, value]) => [key, Number(value)])),
              );
              setNotice("Point settings saved.");
            } catch (err) {
              setNotice(messageOf(err));
            } finally {
              setSaving(false);
            }
          }}
        >
          <fieldset disabled={saving}>
            {(Object.keys(labels) as (keyof Settings)[]).map((key) => (
              <label key={key}>
                {labels[key]}
                <input
                  name={key}
                  type="number"
                  required
                  min={0}
                  max={2147483647}
                  defaultValue={settings[key]}
                />
              </label>
            ))}
            <button className="btn fill" type="submit">
              Save point settings
            </button>
          </fieldset>
        </form>
      )}
      <p role="status">{notice}</p>
    </section>
  );
}
