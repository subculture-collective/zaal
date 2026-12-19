import { useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";

const base = "/api/me/deck";
const flags = {
  enabled: "Enable deck submissions",
  followers_only: "Only accept submissions from followers",
  allow_duplicates: "Allow duplicate links",
  chapter_on_open: "Start a chapter when opening a link",
};
const powers = {
  can_triage: "Review submissions",
  can_set_now_playing: "Set now playing",
  can_curate: "Organize the deck",
};
type Settings = Record<keyof typeof flags, boolean> & { command: string };
type Helper = Record<keyof typeof powers, boolean> & { name: string };
type Deck = { ai_granted: boolean; ai_enabled: boolean; settings: Settings; helpers: Helper[] };

export function DeckSettings() {
  const [deck, setDeck] = useState<Deck>();
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    api<Deck>("GET", base).then(
      (data) => {
        if (active) setDeck(data);
      },
      (err) => {
        if (active) setNotice(messageOf(err));
      },
    );
    return () => {
      active = false;
    };
  }, []);
  async function save(method: string, path: string, body?: unknown) {
    setSaving(true);
    try {
      await api(method, path, body);
      setDeck(await api<Deck>("GET", base));
      setNotice("Deck updated.");
    } catch (err) {
      setNotice(messageOf(err));
    } finally {
      setSaving(false);
    }
  }
  function helperForm(helper?: Helper) {
    return (
      <form
        key={helper?.name ?? ""}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const name = helper?.name ?? String(data.get("name")).trim();
          if (!name) return;
          void save(
            "PUT",
            `${base}/helpers/${encodeURIComponent(name)}`,
            Object.fromEntries(Object.keys(powers).map((k) => [k, data.has(k)])),
          );
        }}
      >
        <fieldset disabled={saving}>
          <legend>{helper?.name ?? "New helper"}</legend>
          {!helper && (
            <label>
              Account name
              <input name="name" required pattern="[a-zA-Z0-9_]{3,25}" />
            </label>
          )}
          {(Object.keys(powers) as (keyof typeof powers)[]).map((k) => (
            <label key={k}>
              <input type="checkbox" name={k} defaultChecked={helper?.[k]} /> {powers[k]}
            </label>
          ))}
          <button className="btn fill" type="submit">
            {helper ? "Update permissions" : "Add helper"}
          </button>
          {helper && (
            <button
              className="btn"
              type="button"
              onClick={() =>
                void save("DELETE", `${base}/helpers/${encodeURIComponent(helper.name)}`)
              }
            >
              Remove {helper.name}
            </button>
          )}
        </fieldset>
      </form>
    );
  }
  return (
    <section className="panel">
      <h2>Link deck</h2>
      {deck && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void save("PUT", base, {
                command: data.get("command"),
                ...Object.fromEntries(Object.keys(flags).map((k) => [k, data.has(k)])),
              });
            }}
          >
            <fieldset disabled={saving}>
              <label>
                Submission command
                <input name="command" maxLength={33} defaultValue={deck.settings.command} />
              </label>
              <p>Leave the command blank to accept links without a command.</p>
              <p>
                Deck submissions also enable <code>!question</code>. Each viewer can ask one
                question every 20 seconds.
              </p>
              {(Object.keys(flags) as (keyof typeof flags)[]).map((k) => (
                <label key={k}>
                  <input type="checkbox" name={k} defaultChecked={deck.settings[k]} /> {flags[k]}
                </label>
              ))}
              <button className="btn fill" type="submit">
                Save deck settings
              </button>
            </fieldset>
          </form>
          <h3>AI summaries</h3>
          {deck.ai_granted ? (
            <>
              <p>
                When on, Zaal sends up to 5,500 characters from each newly approved link to the
                model provider. If related search is configured, the deck team can send words from
                an approved article’s original headline to SearXNG and its news providers. Turning
                this off stops new searches and cancels queued summaries.
              </p>
              <button
                className="btn"
                type="button"
                disabled={saving}
                onClick={() => void save("PUT", `${base}/ai`, { enabled: !deck.ai_enabled })}
              >
                {deck.ai_enabled ? "Turn off AI summaries" : "Turn on AI summaries"}
              </button>
            </>
          ) : (
            <p>AI summaries are off. An admin must allow them for this channel first.</p>
          )}
          <h3>Deck helpers</h3>
          <p>Helpers get only the permissions you select. Chat moderation is separate.</p>
          {deck.helpers.map(helperForm)}
          {helperForm()}
        </>
      )}
      <p role="status">{notice}</p>
    </section>
  );
}
