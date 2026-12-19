import { useEffect, useState } from "react";
import { api, messageOf, upload } from "../account-api.ts";
import { type Emote, emotesPath } from "../emotes.ts";
import { screens } from "../presentation-state.ts";
import { MixRules } from "./MixRules.tsx";

type Item = { file: string; label: string };
type Library = { items: Item[]; canUpload: boolean };
const layers = { scenes: "Scenes", alerts: "Alerts", names: "Stage nameplates", ticker: "Ticker" };

export function StreamCommands({ channel }: { channel: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [media, setMedia] = useState<Emote[]>([]);
  const path = `/api/channels/${encodeURIComponent(channel)}/media`;
  const [library, setLibrary] = useState<Library>();
  useEffect(() => {
    void api<Library>("GET", path).then(setLibrary, (e) => setMessage(messageOf(e)));
  }, [path]);
  async function add(file: File) {
    if (file.size > 50 * 1024 * 1024) {
      setMessage("Choose a file up to 50 MB.");
      return;
    }
    setBusy(true);
    setMessage("Uploading…");
    try {
      const item = await upload<Item>(`${path}?name=${encodeURIComponent(file.name)}`, file);
      setLibrary((old) => old && { ...old, items: [item, ...old.items] });
      setCode(item.file);
      setMessage("Added to the library.");
    } catch (e) {
      setMessage(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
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
      <h2>Mix commands</h2>
      <fieldset disabled={busy}>
        <div className="field-action">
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
        </div>
        <div className="field-action">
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
        </div>
        {library?.canUpload && (
          <label>
            Upload image or video (up to 50 MB)
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void add(file);
              }}
            />
          </label>
        )}
        <div className="field-action">
          <label>
            Channel media
            <select value={code} onChange={(e) => setCode(e.target.value)}>
              <option value="">Choose media or an emote</option>
              {library?.items.map((item) => (
                <option key={item.file} value={item.file}>
                  {item.label}
                </option>
              ))}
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
            Play media
          </button>
          <button className="btn" type="button" onClick={() => void send("remove")}>
            Remove media
          </button>
        </div>
      </fieldset>
      <p role="status">{message}</p>
      <MixRules channel={channel} scene={scene} layer={layer} media={code} />
    </section>
  );
}
