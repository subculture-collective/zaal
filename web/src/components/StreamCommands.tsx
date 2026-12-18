import { useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { type Emote, emotesPath } from "../emotes.ts";
import { screens } from "../presentation-state.ts";

const layers = { scenes: "Scenes", alerts: "Alerts", names: "Stage nameplates", ticker: "Ticker" };

export function StreamCommands({ channel }: { channel: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [media, setMedia] = useState<Emote[]>([]);
  const [code, setCode] = useState("");
  const [layer, setLayer] = useState("scenes");
  const [scene, setScene] = useState("starting");
  useEffect(() => {
    void api<{ emotes: Emote[] }>("GET", emotesPath(channel)).then(
      (data) => setMedia(data.emotes),
      () => setMessage("Could not load channel images."),
    );
  }, [channel]);
  async function send(action: string, value = "") {
    setBusy(true);
    setMessage("Sending…");
    try {
      await api("POST", `/api/channels/${encodeURIComponent(channel)}/commands`, { action, value });
      setMessage("Mix updated.");
    } catch (error) {
      setMessage(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2>Mix commands for {channel}</h2>
      <fieldset disabled={busy}>
        <label>
          Presentation scene
          <select value={scene} onChange={(e) => setScene(e.target.value)}>
            {Object.entries({ ...screens, live: "Live video" }).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button className="btn" type="button" onClick={() => void send("scene", scene)}>
          Switch scene
        </button>
        <label>
          Mix layer
          <select value={layer} onChange={(e) => setLayer(e.target.value)}>
            {Object.entries(layers).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button className="btn" type="button" onClick={() => void send("show", layer)}>
          Show layer
        </button>
        <button className="btn" type="button" onClick={() => void send("hide", layer)}>
          Hide layer
        </button>
        <label>
          Channel image
          <select value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">{media.length ? "Choose an emote" : "No channel emotes"}</option>
            {media.map((item) => (
              <option key={item.code} value={item.code}>
                {item.code}
              </option>
            ))}
          </select>
        </label>
        <button
          className="btn"
          type="button"
          disabled={!code}
          onClick={() => void send("play", code)}
        >
          Play image
        </button>
        <button className="btn" type="button" onClick={() => void send("remove")}>
          Remove image
        </button>
      </fieldset>
      <p role="status">{message}</p>
    </section>
  );
}
