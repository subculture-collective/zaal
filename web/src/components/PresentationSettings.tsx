import { type FormEvent, useEffect, useState } from "react";
import { api } from "../account-api.ts";
import { type Presentation, screens } from "../presentation-state.ts";

const path = "/api/channel/presentation";
function localTime(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function PresentationSettings() {
  const [state, setState] = useState<Presentation>();
  const [message, setMessage] = useState("Loading presentation…");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void api<Presentation>("GET", path).then(
      (data) => {
        if (active) {
          setState(data);
          setMessage("");
        }
      },
      () => {
        if (active) setMessage("Could not load presentation. Reload to retry.");
      },
    );
    return () => {
      active = false;
    };
  }, []);
  async function save(data: Presentation) {
    setBusy(true);
    try {
      setState(await api<Presentation>("PUT", path, data));
      setMessage(data.screen ? "Presentation saved." : "Presentation cleared.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name)).trim();
    void save({
      screen: field("screen") as keyof typeof screens,
      title: field("title"),
      next: field("next"),
      link: field("link"),
      until: field("until") ? new Date(field("until")).toISOString() : undefined,
    });
  }
  return (
    <section>
      <h2>Presentation</h2>
      {state && (
        <form onSubmit={submit} key={JSON.stringify(state)}>
          <p>{state.screen ? screens[state.screen] : "Off"}</p>
          <label>
            Screen{" "}
            <select name="screen" defaultValue={state.screen}>
              {Object.entries(screens).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Screen title
            <input name="title" maxLength={60} defaultValue={state.title} />
          </label>
          <label>
            Count down to (local time)
            <input type="datetime-local" name="until" defaultValue={localTime(state.until)} />
          </label>
          <label>
            Up next
            <input name="next" maxLength={60} defaultValue={state.next} />
          </label>
          <label>
            Link
            <input type="url" name="link" maxLength={512} defaultValue={state.link} />
          </label>
          <button type="submit" disabled={busy} className="btn fill">
            {state.screen ? "Update screen" : "Enable screen"}
          </button>
          <button
            type="button"
            disabled={busy || !state.screen}
            className="btn"
            onClick={() => void save({})}
          >
            Clear screen
          </button>
        </form>
      )}
      <p role="status">{message}</p>
      <div className="desk-foot">
        <label>
          Presentation URL
          <input
            readOnly
            value={new URL("/presentation.html", location.origin).href}
            onFocus={(e) => e.target.select()}
          />
        </label>
        <div className="desk-links">
          <a href="/presentation.html?setup=1" target="_blank" rel="noreferrer">
            Pair OBS
          </a>
          <a href="/presentation.html?demo=1" target="_blank" rel="noreferrer">
            Preview sample
          </a>
        </div>
      </div>
    </section>
  );
}
