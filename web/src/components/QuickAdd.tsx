import { useEffect, useState } from "react";
import { api, fields, messageOf } from "../account-api.ts";
import { Shell } from "./Shell.tsx";

const base = "/api/me/deck/quick-add";
type Status = { active: boolean; ready: boolean; channel: string };
type Shelf = { id: string; name: string };

// Runs on an untrusted page. Never interpolate a token or user data here.
// Leave userinfo and fragments behind, including fragments used for share links.
const bookmark = `javascript:void window.open('${location.origin}/account.html?quick-add#'+encodeURIComponent(location.origin+location.pathname+location.search),'_blank','noopener,noreferrer')`;

export function QuickAddSettings() {
  const [status, setStatus] = useState<Pick<Status, "active" | "ready">>();
  const [token, setToken] = useState("");
  const [error, show] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    api<Status>("GET", base).then(
      (data) => {
        if (current) setStatus(data);
      },
      (err) => {
        if (current) show(messageOf(err));
      },
    );
    const hide = () => setToken("");
    window.addEventListener("pagehide", hide);
    return () => {
      current = false;
      window.removeEventListener("pagehide", hide);
    };
  }, []);
  async function change(create: boolean) {
    setBusy(true);
    setToken("");
    show("");
    try {
      const result = await api<{ token?: string }>(create ? "POST" : "DELETE", base);
      setToken(result.token ?? "");
      setStatus({ active: create, ready: create });
    } catch (err) {
      show(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  if (window.top !== window) return null;
  return (
    <section className="panel" aria-label="Quick add">
      <h2>Quick add</h2>
      <p>Save the page you’re reading to your deck or a shelf. You can add 20 links a minute.</p>
      {status?.active && (
        <>
          {status.ready ? (
            <p>
              Drag{" "}
              <a
                href="/account.html?quick-add"
                ref={(node) => {
                  if (node) node.href = bookmark;
                }}
              >
                Add to Zaal
              </a>{" "}
              to your bookmarks bar. On another page, click the bookmark and confirm the link in
              Zaal.
            </p>
          ) : (
            <p>This browser needs a new token.</p>
          )}
          <p>
            Replacing the token moves quick add to this browser and disables the previous token.
          </p>
        </>
      )}
      {token && (
        <>
          <label>
            Quick-add token
            <input className="mono" readOnly value={token} />
          </label>
          <p>Shown once. This browser already has it. Keep it private.</p>
          <button type="button" className="btn" onClick={() => setToken("")}>
            Hide token
          </button>
        </>
      )}
      {status && (
        <button type="button" className="btn" disabled={busy} onClick={() => void change(true)}>
          {status.active ? "Replace quick-add token" : "Create quick-add token"}
        </button>
      )}
      {status?.active && (
        <button type="button" className="btn" disabled={busy} onClick={() => void change(false)}>
          Revoke quick-add token
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function QuickAdd({ url }: { url: string }) {
  const [target, setTarget] = useState<{ channel: string; shelves: Shelf[] }>();
  const [busy, setBusy] = useState(false);
  const [error, show] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => {
    let current = true;
    async function load() {
      const { channel, ready } = await api<Status>("GET", base);
      if (!ready) throw new Error("Set up quick add in this browser first.");
      const { shelves } = await api<{ shelves: Shelf[] }>(
        "GET",
        `/api/channels/${encodeURIComponent(channel)}/shelves`,
      );
      if (current) setTarget({ channel, shelves });
    }
    void load().catch((err) => {
      if (current) show(messageOf(err));
    });
    return () => {
      current = false;
    };
  }, []);
  async function add(form: HTMLFormElement) {
    if (!target || busy) return;
    const { url, shelf } = fields(form);
    setBusy(true);
    show("");
    try {
      await api("POST", `${base}/add`, { channel: target.channel, url, shelf });
      setSaved(shelf ? "Saved to shelf." : "Added to deck.");
    } catch (err) {
      show(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell>
      <div className="account">
        <h1>Quick add</h1>
        {saved ? (
          <p role="status">{saved} You can close this tab.</p>
        ) : (
          target && (
            <form
              className="panel"
              onSubmit={(event) => {
                event.preventDefault();
                void add(event.currentTarget);
              }}
            >
              <h2>{target.channel}</h2>
              <label>
                Page address
                <textarea dir="ltr" name="url" rows={4} required defaultValue={url} />
              </label>
              <p>
                Remove private details before saving. Deck links are approved immediately. Anyone
                with a shelf’s share link can see its contents.
              </p>
              <label>
                Destination
                <select name="shelf">
                  <option value="">Deck</option>
                  {target.shelves.map(({ id, name }) => (
                    <option key={id} value={id}>
                      Shelf · {name}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn fill" disabled={busy} type="submit">
                Add link
              </button>
            </form>
          )
        )}
        {error && (
          <p role="alert">
            {error} <a href="/account.html#channel">Account settings</a>
          </p>
        )}
      </div>
    </Shell>
  );
}
