import { useEffect, useState } from "react";
import { api } from "../account-api.ts";

const path = "/api/channel/mix";
const labels = { scenes: "Scenes", alerts: "Alerts", ticker: "Ticker", names: "Stage nameplates" };
type Layers = Record<keyof typeof labels, boolean>;
export function MixLayers() {
  const [layers, setLayers] = useState<Layers>();
  const [message, setMessage] = useState("Loading layers…");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<Layers>("GET", path).then(
      (data) => {
        setLayers(data);
        setMessage("");
      },
      () => setMessage("Could not load layers. Reload to retry."),
    );
  }, []);
  return (
    <section>
      <h2>Stage mix</h2>
      <p>Show these layers in the live mix and its recording. Browser sources stay separate.</p>
      {layers && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            setBusy(true);
            try {
              setLayers(
                await api<Layers>(
                  "PUT",
                  path,
                  Object.fromEntries(Object.keys(labels).map((k) => [k, form.has(k)])),
                ),
              );
              setMessage("Mix layers saved.");
            } catch {
              setMessage("Could not save layers. Try again.");
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset disabled={busy}>
            {(Object.keys(labels) as (keyof Layers)[]).map((k) => (
              <label key={k}>
                <input type="checkbox" name={k} defaultChecked={layers[k]} />
                {labels[k]}
              </label>
            ))}
            <button className="btn fill" type="submit">
              Save mix layers
            </button>
          </fieldset>
        </form>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
