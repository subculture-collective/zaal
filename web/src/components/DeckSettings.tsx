import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, messageOf } from "../account-api.ts";

const base = "/api/me/deck";
const flags = {
  enabled: "Enable deck submissions",
  followers_only: "Only accept submissions from followers",
  allow_duplicates: "Allow duplicate links",
  chapter_on_open: "Start a chapter when opening a link",
};
type Settings = Record<keyof typeof flags, boolean> & { command: string };
type Deck = { ai_granted: boolean; ai_enabled: boolean; settings: Settings };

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
          <p>
            Add helpers and set their permissions in <Link to={{ hash: "roles" }}>Roles</Link>.
          </p>
        </>
      )}
      <p role="status">{notice}</p>
    </section>
  );
}
