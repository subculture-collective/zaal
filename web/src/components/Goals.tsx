import { type FormEvent, useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import type { Settings } from "../goals.ts";

export function Goals({ channel }: { channel: string }) {
  const path = `/api/channels/${encodeURIComponent(channel)}/goals`;
  const [data, setData] = useState<Settings>();
  const [message, setMessage] = useState("Loading goal…");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<Settings>("GET", path).then(
      (value) => {
        setData(value);
        setMessage("");
      },
      () => setMessage("Could not load goal. Reload to retry."),
    );
  }, [path]);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data || busy) return;
    const form = new FormData(e.currentTarget);
    const items = String(form.get("items"))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    setBusy(true);
    setMessage("Saving…");
    try {
      const saved = await api<Settings>("PUT", path, {
        kind: data.kind,
        label: form.get("label") ?? "",
        current: Number(form.get("current")),
        target: Number(form.get("target")),
        items,
      });
      setData(saved);
      setMessage("Goal and ticker saved.");
    } catch (error) {
      setMessage(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2>Goal and ticker</h2>
      {data && (
        <form onSubmit={save}>
          <fieldset disabled={busy}>
            <label>
              Goal type
              <select
                value={data.kind}
                onChange={(e) => setData({ ...data, kind: e.target.value })}
              >
                <option value="">No goal</option>
                <option value="followers">Followers</option>
                <option value="custom">Custom</option>
              </select>
            </label>
            {data.kind === "followers" && <p>{data.followers} followers at last load</p>}
            {data.kind === "custom" && (
              <>
                <label>
                  Goal label
                  <input required name="label" maxLength={60} defaultValue={data.label} />
                </label>
                <label>
                  Current value
                  <input
                    required
                    name="current"
                    type="number"
                    min={0}
                    max={2147483647}
                    defaultValue={data.current}
                  />
                </label>
              </>
            )}
            {data.kind && (
              <label>
                Target
                <input
                  required
                  name="target"
                  type="number"
                  min={1}
                  max={2147483647}
                  defaultValue={data.target || undefined}
                />
              </label>
            )}
            <label>
              Ticker items
              <textarea name="items" rows={4} defaultValue={data.items.join("\n")} />
            </label>
            <p className="quiet">
              One per line, up to 20 items of 160 characters each. Leave blank to hide the ticker.
            </p>
            <button className="btn fill" type="submit">
              Save goal and ticker
            </button>
          </fieldset>
        </form>
      )}
      <p role="status">{message}</p>
      <div className="desk-foot">
        <label>
          Goal and ticker source
          <input
            readOnly
            value={`${location.origin}/goals.html`}
            onFocus={(e) => e.target.select()}
          />
        </label>
        <div className="desk-links">
          <a href="/goals.html?setup=1" target="_blank" rel="noreferrer">
            Pair OBS
          </a>
          <a href="/goals.html?demo=1" target="_blank" rel="noreferrer">
            Preview sample
          </a>
        </div>
      </div>
    </section>
  );
}
