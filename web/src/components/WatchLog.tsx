import { useState } from "react";
import { api, messageOf } from "../account-api.ts";

import { type Audience, type Flag, PublishFlag, usePrivateView } from "./FlagSharing.tsx";

const reasons = {
  watching: "Marked as watching",
  new: "Account under 24 hours old",
  first: "First message in this channel",
  held: "Held for review",
  reported: "Open chat report in this channel",
};
type Condition = keyof typeof reasons;
type Log = {
  flags: Flag[];
  audiences: Audience[];
  removals: { id: number; name: string; category: string; reason: string }[];
  shares: { id: number; label: string; name: string; record: boolean; expires: string }[];
  conditions: Condition[];
  watching: string[];
  messages: {
    id: string;
    name: string;
    text: string;
    at: string;
    matched: Condition[];
    actions: { at: string; moderator: string; action: string }[];
  }[];
};

export function WatchLog({ channel }: { channel: string }) {
  const path = `/api/channels/${encodeURIComponent(channel)}/watch`;
  const { value: log, error, refresh } = usePrivateView<Log>(path);
  const [status, show] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState<string[]>([]);
  const chatter = log?.messages.find((m) => selected.includes(m.id))?.name;
  const [link, setLink] = useState("");
  async function manage(body: object, success: string) {
    setBusy(true);
    setLink("");
    try {
      const { token } = await api<{ token?: string }>("POST", path, body);
      if (token) setLink(`${location.origin}/evidence.html#${token}`);
      select([]);
      show(success);
      refresh();
    } catch (err) {
      refresh();
      show(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  async function update(body?: object) {
    select([]);
    setLink("");
    setBusy(true);
    try {
      if (body) await api<Log>("PUT", path, body);
      refresh();
      show(body ? "Watch settings saved." : "Watch log refreshed.");
    } catch (err) {
      refresh();
      show(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="console">
      <div>
        <h2>Watch log for {channel}</h2>
        <p>
          Shows the latest 100 matches. Messages expire after 30 days unless attached to a flag.
        </p>
        <button type="button" disabled={busy} onClick={() => update()}>
          Refresh watch log
        </button>
        <p aria-live="polite">{error || status || (!log ? "Loading watch log…" : "")}</p>
        {log?.messages.length === 0 && <p>No matching messages.</p>}
        <ul aria-label="Watched messages">
          {log?.messages.map((m) => (
            <li key={m.id}>
              <label>
                <input
                  type="checkbox"
                  aria-label={`Select message from ${m.name}`}
                  checked={selected.includes(m.id)}
                  disabled={busy || (!!chatter && chatter !== m.name)}
                  onChange={(e) =>
                    select(
                      e.target.checked ? [...selected, m.id] : selected.filter((id) => id !== m.id),
                    )
                  }
                />{" "}
                <strong>{m.name}</strong> · {new Date(m.at).toLocaleString()}
              </label>
              <p>{m.text}</p>
              <p className="quiet">{m.matched.map((key) => reasons[key]).join(" · ")}</p>
              {m.actions.map((a) => (
                <p key={`${a.at}-${a.action}-${a.moderator}`}>
                  {new Date(a.at).toLocaleString()} · {a.moderator} · {a.action}
                </p>
              ))}
            </li>
          ))}
        </ul>
      </div>
      {log && (
        <div>
          <h2>Flags and links</h2>
          {!chatter && (
            <p>Select messages from one chatter to flag them or create a private link.</p>
          )}
          {chatter && (
            <div key={chatter}>
              <p>
                {selected.length} selected from <strong>{chatter}</strong>.{" "}
                <button type="button" disabled={busy} onClick={() => select([])}>
                  Clear selection
                </button>
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  const context = String(data.get("context"));
                  if (Array.from(context).length > 4000) {
                    show("Shorten private context to 4,000 characters or fewer.");
                    return;
                  }
                  void manage(
                    {
                      action: "flag",
                      messages: selected,
                      category: data.get("category"),
                      context,
                    },
                    "Flag saved for 90 days.",
                  );
                }}
              >
                <label>
                  Category{" "}
                  <select name="category">
                    {["harassment", "hate", "spam", "ban evasion", "doxxing", "other"].map(
                      (category) => (
                        <option key={category}>{category}</option>
                      ),
                    )}
                  </select>
                </label>
                <label>
                  Private context (up to 4,000 characters) <textarea name="context" rows={4} />
                </label>
                <button type="submit" disabled={busy}>
                  Flag with evidence
                </button>
              </form>
              <h3>Create a read-only link</h3>
              <p>
                Anyone with the link can see the channel, chatter, message text and times. A record
                includes up to 100 recent matches and current flag categories. New activity stays
                private.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  const action = data.get("scope");
                  void manage(
                    {
                      action,
                      messages: action === "record" ? selected.slice(0, 1) : selected,
                      label: data.get("label"),
                      days: Number(data.get("days")),
                    },
                    "Link created.",
                  );
                }}
              >
                <label>
                  Share{" "}
                  <select name="scope">
                    <option value="messages">Selected messages only</option>
                    <option value="record">Chatter record</option>
                  </select>
                </label>
                <label>
                  Private label <input name="label" maxLength={100} required />
                </label>
                <label>
                  Days until expiry{" "}
                  <input name="days" type="number" required min={1} max={30} defaultValue={7} />
                </label>
                <button type="submit" disabled={busy}>
                  Create link
                </button>
              </form>
            </div>
          )}
          {link && (
            <div>
              <p>Copy this link now. It appears only once. Keep it out of chat.</p>
              <label>
                Private link <input readOnly value={link} onFocus={(e) => e.target.select()} />
              </label>
              <button type="button" onClick={() => setLink("")}>
                Hide link
              </button>
            </div>
          )}
          {log.removals.map((r) => (
            <p key={r.id}>
              Site admin removed {r.category} flag for {r.name} · {r.reason}
            </p>
          ))}
          <h3>Active flags</h3>
          <ul aria-label="Active flags">
            {log.flags.map((f) => (
              <li key={f.id}>
                <strong>
                  {f.name} · {f.category}
                </strong>{" "}
                · expires {new Date(f.expires).toLocaleString()}
                <details>
                  <summary>Context and evidence ({f.evidence.length})</summary>
                  <p>{f.context}</p>
                  {f.evidence.map((m) => (
                    <p key={m.id}>
                      {new Date(m.at).toLocaleString()} · {m.text}
                    </p>
                  ))}
                </details>
                <PublishFlag
                  channel={channel}
                  flag={f}
                  audiences={log.audiences}
                  manage={manage}
                  busy={busy}
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => manage({ action: "renew", id: f.id }, "Flag renewed for 90 days.")}
                >
                  Renew for 90 days
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => manage({ action: "withdraw", id: f.id }, "Flag withdrawn.")}
                >
                  Withdraw flag
                </button>
              </li>
            ))}
          </ul>
          <h3>Active links</h3>
          <ul aria-label="Active links">
            {log.shares.map((s) => (
              <li key={s.id}>
                <strong>{s.label}</strong> · {s.name} · {s.record ? "record" : "messages"} · expires{" "}
                {new Date(s.expires).toLocaleString()}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => manage({ action: "revoke", id: s.id }, "Link revoked.")}
                >
                  Revoke link
                </button>
              </li>
            ))}
          </ul>
          <h2>What to log</h2>
          <form
            key={log.conditions.join(",")}
            onSubmit={(e) => {
              e.preventDefault();
              void update({ conditions: new FormData(e.currentTarget).getAll("condition") });
            }}
          >
            {Object.entries(reasons).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  name="condition"
                  value={key}
                  defaultChecked={log.conditions.includes(key as Condition)}
                />{" "}
                {label}
              </label>
            ))}
            <button disabled={busy} type="submit">
              Save conditions
            </button>
          </form>
          <h3>Watching</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void update({ watch: new FormData(e.currentTarget).get("name") });
            }}
          >
            <label>
              Account name <input name="name" required />
            </label>
            <button type="submit" disabled={busy}>
              Watch account
            </button>
          </form>
          <ul>
            {log.watching.map((name) => (
              <li key={name}>
                {name}{" "}
                <button type="button" disabled={busy} onClick={() => update({ remove: name })}>
                  Stop watching {name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
