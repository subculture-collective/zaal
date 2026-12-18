import { useEffect, useRef, useState } from "react";
import { api, fields, messageOf } from "../account-api.ts";
import { broadcastOf } from "../channel.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";

type Evidence = { at: string; text: string };
export type Flag = {
  id: number;
  name: string;
  category: string;
  context: string;
  created: string | null;
  expires: string;
  evidence: (Evidence & { id: string })[];
  publications: { id: string; source: string; members: string[]; explanation: string }[];
};
export type Audience = {
  source: string;
  name: string | null;
  owner: string;
  members: { id: string; name: string }[];
};
type Warning = {
  id: string;
  name: string;
  channel: string;
  category: string;
  explanation: string;
  shared: string;
  arrived: string;
  expires: string;
  evidence: Evidence[];
  decision: string | null;
  reported: boolean;
};
type Report = Warning & { flag: number; reason: string };

function date(at: string) {
  return new Date(at).toLocaleString();
}

// Don't leave private evidence on a hidden tab or after a failed, slow or stale read.
export function usePrivateView<T>(path: string) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState("");
  const reload = useRef<() => void>(() => {});
  useEffect(() => {
    let timer: number;
    let request: AbortController | undefined;
    async function refresh() {
      window.clearTimeout(timer);
      request?.abort();
      if (document.hidden) {
        setValue(undefined);
        return;
      }
      const current = new AbortController();
      request = current;
      try {
        const res = await fetch(path, {
          signal: AbortSignal.any([current.signal, AbortSignal.timeout(4000)]),
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`Private view unavailable (${res.status}).`);
        const next = await res.json();
        if (!current.signal.aborted) {
          setValue(next);
          setError("");
        }
      } catch (err) {
        if (!current.signal.aborted) {
          setValue(undefined);
          setError(messageOf(err));
        }
      } finally {
        if (!current.signal.aborted) timer = window.setTimeout(refresh, 2000);
      }
    }
    reload.current = refresh;
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      request?.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [path]);
  return { value, error, refresh: () => reload.current() };
}

function label(a: Audience) {
  return a.name ? `${a.name} (owner ${a.owner})` : "Direct partner";
}

export function PublishFlag({
  channel,
  flag,
  audiences,
  busy,
  manage,
}: {
  channel: string;
  flag: Flag;
  audiences: Audience[];
  busy: boolean;
  manage: (body: object, message: string) => Promise<void>;
}) {
  const options = audiences.filter(
    (a) => a.members.length && !flag.publications.some((p) => p.source === a.source),
  );
  return (
    <>
      {!flag.publications.length && <p>Private flag</p>}
      {flag.publications.map((p) => {
        const group = audiences.find((a) => a.source === p.source);
        return (
          <div key={p.id}>
            <p>
              {group && label(group)} · {p.members.join(", ") || "No remaining recipients"} ·{" "}
              {p.explanation}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => manage({ action: "unshare", share: p.id }, "Sharing stopped.")}
            >
              Stop sharing
            </button>
          </div>
        );
      })}
      {!!options.length && (
        <details>
          <summary>Share a warning</summary>
          <form
            key={JSON.stringify(options)}
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const chosen = options.filter((a) => data.getAll("source").includes(a.source));
              void manage(
                {
                  action: "publish",
                  id: flag.id,
                  explanation: data.get("explanation"),
                  messages: data.getAll("message"),
                  audiences: chosen.map((a) => ({
                    source: a.source,
                    recipients: a.members.map((m) => m.id),
                  })),
                },
                "Warning shared with the selected channels.",
              );
            }}
          >
            <p>
              Preview for {flag.name} · {flag.category} from {channel} ·{" "}
              {flag.created ? `flagged ${date(flag.created)}` : "original date unavailable"} ·
              expires {date(flag.expires)}
            </p>
            <fieldset>
              <legend>Choose partners or groups</legend>
              {options.map((a) => (
                <label key={a.source}>
                  <input type="checkbox" name="source" value={a.source} /> {label(a)} ·{" "}
                  {a.members.map((m) => m.name).join(", ")}
                </label>
              ))}
            </fieldset>
            <label>
              Explanation for recipients <textarea name="explanation" required maxLength={1000} />
            </label>
            <fieldset>
              <legend>Select evidence</legend>
              {flag.evidence.map((m) => (
                <label key={m.id}>
                  <input type="checkbox" name="message" value={m.id} /> {date(m.at)} · {m.text}
                </label>
              ))}
            </fieldset>
            <p>
              Only selected messages and this explanation go with the warning. Leave out private
              notes, personal details and moderator names. Recipients decide how to respond. They
              may keep copies.
            </p>
            <button type="submit" disabled={busy}>
              Share selected evidence
            </button>
          </form>
        </details>
      )}
    </>
  );
}

async function ban(channel: string, id: string) {
  const { gatewayUrl } = chatConfig(import.meta.env, location.search);
  const { client } = await openSession(gatewayUrl);
  client.connect();
  try {
    await client.rpc("chat:ban", { channel: `chat:${broadcastOf(channel)}`, warning: id });
  } catch (err) {
    throw new Error((err as { message?: string }).message || "Ban failed. Check the audit log.");
  } finally {
    client.disconnect();
  }
}

function WarningDetails({ item }: { item: Warning }) {
  return (
    <>
      <h3>
        {item.name} · {item.category} from {item.channel}
      </h3>
      <p>
        Seen in chat {date(item.arrived)} · shared {date(item.shared)} · expires{" "}
        {date(item.expires)}
      </p>
      <p>{item.explanation}</p>
      {item.evidence.map((m) => (
        <blockquote key={`${m.at}-${m.text}`}>
          {date(m.at)} · {m.text}
        </blockquote>
      ))}
    </>
  );
}

export function Warnings({ channel, admin = false }: { channel: string; admin?: boolean }) {
  const watch = `/api/channels/${encodeURIComponent(channel)}/watch`;
  const path = admin ? "/api/safety/misuse" : `${watch}/warnings`;
  const { value, error, refresh } = usePrivateView<(Warning | Report)[]>(path);
  const [busy, setBusy] = useState(false);
  const [status, show] = useState("");
  async function act(item: Warning | Report, action: string, reason?: string) {
    setBusy(true);
    try {
      if (action === "ban") await ban(channel, item.id);
      else if ("flag" in item) await api("POST", path, { id: item.flag, explanation: reason });
      else await api("POST", watch, { action, share: item.id, explanation: reason });
      show(action === "ban" ? "Channel ban applied." : "Saved.");
    } catch (err) {
      show(messageOf(err));
    } finally {
      setBusy(false);
      refresh();
    }
  }
  if (!value?.length) return error ? <p>{error}</p> : null;
  return (
    <section aria-label={admin ? "Flag misuse reports" : "Shared warnings"}>
      <h2>{admin ? "Flag misuse reports" : "Shared warnings"}</h2>
      <p aria-live="polite">{status}</p>
      <div aria-live="polite">
        {value?.map((item) => (
          <article key={item.id}>
            <WarningDetails item={item} />
            {"flag" in item ? (
              <p>Reported for {item.reason}</p>
            ) : (
              <>
                <p>Channel decision · {item.decision || "No decision yet"}</p>
                <button type="button" disabled={busy} onClick={() => act(item, "watching")}>
                  Watch
                </button>
                <button type="button" disabled={busy} onClick={() => act(item, "dismissed")}>
                  Dismiss
                </button>
                <details>
                  <summary>Ban from this channel</summary>
                  <p>
                    This bans {item.name} from {channel} and records the action in the audit log.
                  </p>
                  <button
                    type="button"
                    disabled={busy || item.decision === "banned"}
                    onClick={() => act(item, "ban")}
                  >
                    Confirm channel ban
                  </button>
                </details>
              </>
            )}
            {item.reported ? (
              <p>Reported to site admins.</p>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(item, admin ? "remove" : "report", fields(e.currentTarget).reason);
                }}
              >
                <label>
                  {admin
                    ? "Reason shown to the originating channel"
                    : "Misuse report for site admins"}{" "}
                  <textarea name="reason" required maxLength={1000} />
                </label>
                <button type="submit" disabled={busy}>
                  {admin ? "Remove flag" : "Report misuse"}
                </button>
              </form>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
