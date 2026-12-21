import { useState } from "react";
import { api, messageOf } from "../account-api.ts";

// The types the alerts source shows; control/internal/events/testalert.go.
const types = [
  ["follow", "New follower"],
  ["clip", "New clip"],
  ["redemption", "Reward redemption"],
  ["raid.in", "Incoming raid"],
];

/** Sends a test alert to the signed-in streamer's own alert sources. */
export function TestAlerts() {
  const [type, setType] = useState("follow");
  const [message, setMessage] = useState("");
  async function send() {
    setMessage("Sending…");
    try {
      await api("POST", "/api/channel/alerts/test", { type });
      setMessage("Test alert sent.");
    } catch (error) {
      setMessage(messageOf(error));
    }
  }
  return (
    <section>
      <h2>Alerts</h2>
      <p className="quiet">
        A test goes to your real alerts source. Viewers see it if that source is on air.
      </p>
      <label>
        Alert type
        <select value={type} onChange={(e) => setType(e.target.value)}>
          {types.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <div className="desk-foot">
        <button type="button" className="btn" onClick={send}>
          Send test alert
        </button>
      </div>
      <p role="status">{message}</p>
    </section>
  );
}
