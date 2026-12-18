import { useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";

const triggers = {
  follow: "New follower",
  live: "Stream starts",
  "raid.in": "Incoming raid",
  "goal.reached": "Goal reached",
  "chat.minute": "Messages per minute",
  "deck.now_playing": "Deck item now playing",
};
interface Rule {
  id: number;
  trigger: keyof typeof triggers;
  threshold: number;
  action: string;
  value: string;
  enabled: boolean;
}

export function MixRules({
  channel,
  scene,
  layer,
  media,
}: {
  channel: string;
  scene: string;
  layer: string;
  media: string;
}) {
  const path = `/api/channels/${encodeURIComponent(channel)}/mix-rules`;
  const [rules, setRules] = useState<Rule[]>();
  const [trigger, setTrigger] = useState("follow");
  const [action, setAction] = useState("scene");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<Rule[]>("GET", path).then(setRules, () => setRules(undefined));
  }, [path]);
  if (!rules) return null;
  const threshold = trigger === "raid.in" || trigger === "chat.minute";
  const value =
    action === "scene" ? scene : action === "play" ? media : action === "remove" ? "" : layer;
  async function save(body: unknown, id?: number) {
    setBusy(true);
    try {
      if (id) {
        await api("PUT", `${path}/${id}`, body);
        setRules((old) => old?.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)));
      } else {
        const rule = await api<Rule>("POST", path, body);
        setRules((old) => [...(old ?? []), rule]);
      }
      setMessage("Rules saved.");
    } catch (e) {
      setMessage(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>Automatic mix rules</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save({
            trigger,
            action,
            value,
            threshold: Number(new FormData(e.currentTarget).get("threshold")),
          });
        }}
      >
        <fieldset disabled={busy}>
          <label>
            When
            <select value={trigger} onChange={(e) => setTrigger(e.target.value)}>
              {Object.entries(triggers).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {threshold && (
            <label>
              {trigger === "raid.in" ? "Minimum viewers" : "Minimum messages"}
              <input type="number" min={1} max={2147483647} name="threshold" required />
            </label>
          )}
          <label>
            Then
            <select value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="scene">Switch to {scene}</option>
              <option value="show">Show {layer}</option>
              <option value="hide">Hide {layer}</option>
              <option value="play" disabled={!media}>
                Play selected media
              </option>
              <option value="remove">Remove media</option>
            </select>
          </label>
          <p className="quiet">Choose the scene, layer or media above before saving.</p>
          <button className="btn" disabled={action === "play" && !media} type="submit">
            Add rule
          </button>
        </fieldset>
      </form>
      {rules.map((rule) => (
        <label key={rule.id}>
          <input
            type="checkbox"
            checked={rule.enabled}
            disabled={busy}
            onChange={() => void save({ enabled: !rule.enabled }, rule.id)}
          />
          {triggers[rule.trigger]}
          {rule.threshold > 0 && ` ≥ ${rule.threshold}`} → {rule.action} {rule.value}
        </label>
      ))}
      <p role="status">{message}</p>
    </details>
  );
}
