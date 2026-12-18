// The moderator console: a channel's messages as they arrive, the messages held for review, each
// user's recent messages and the actions against them, one-click delete, time-out, ban and unban,
// slow mode and the link rule, and for admins the audit log. The calls are described in
// deploy/chat/README.md#moderator-console.

import { type FormEvent, useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import { describeAction, time } from "../moderation.ts";
import "../styles/moderate.css";
import "../styles/channel.css";
import { broadcastOf, channelOf } from "../channel.ts";
import { AppealInbox } from "./Appeals.tsx";
import { RaidStatus } from "./RaidStatus.tsx";
import { ReportList } from "./ReportList.tsx";
import { Screening } from "./Screening.tsx";
import { Shell } from "./Shell.tsx";
import { Triage, triagePath } from "./Triage.tsx";
import { useDesk } from "./useDesk.ts";
import { WatchLog } from "./WatchLog.tsx";

interface Access {
  admin: boolean;
  platform: boolean;
}

export function Moderate() {
  const [status, setStatus] = useState("checking your account");
  const [owner, setOwner] = useState("");
  const [helper, setHelper] = useState(false);
  const [access, setAccess] = useState<Access | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function check(): Promise<void> {
      try {
        const me = await fetch("/api/me", { signal: controller.signal });
        if (me.status === 401) {
          setStatus("moderators only: sign in on the account page");
          return;
        }
        if (!me.ok) {
          setStatus(`account check failed: ${me.status}`);
          return;
        }
        const { role, name } = (await me.json()) as { role: string; name: string };
        if (role === "streamer" && !new URLSearchParams(location.search).has("broadcast")) {
          setOwner(name);
          setStatus("");
          return;
        }
        const platform = role === "moderator" || role === "admin";
        if (!platform) {
          const { gatewayUrl, channel } = chatConfig(import.meta.env, location.search);
          const { client } = await openSession(gatewayUrl);
          client.connect();
          try {
            await client.rpc("chat:pending", { channel });
          } catch {
            if (controller.signal.aborted) return;
            const response = await fetch(triagePath(channelOf(channel.slice(5))), {
              method: "HEAD",
              signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            setHelper(response.ok);
            setStatus(response.ok ? "" : "moderators only");
            return;
          } finally {
            client.disconnect();
          }
        }
        if (!controller.signal.aborted) {
          setStatus("");
          setAccess({ admin: role === "admin", platform });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setStatus(`account check failed: ${(error as Error).message}`);
        }
      }
    }
    void check();
    return () => controller.abort();
  }, []);

  const params = new URLSearchParams(location.search);
  const triaging = helper || params.get("tab") === "triage";
  const watching = params.get("tab") === "watch";
  const room = owner || channelOf(chatConfig(import.meta.env, location.search).channel.slice(5));
  params.delete("tab");
  const main = `/moderate.html?${params}`;
  params.set("tab", "watch");
  const watch = `/moderate.html?${params}`;
  params.set("tab", "triage");
  return (
    <Shell>
      <h1>Zaal moderation</h1>
      <p role="status" className="quiet">
        {status}
      </p>
      {(owner || access || helper) && (
        <nav aria-label="Moderation" className="channel-tabs">
          {!helper && (
            <>
              <a aria-current={!watching && !triaging ? "page" : undefined} href={main}>
                Moderation
              </a>
              <a aria-current={watching ? "page" : undefined} href={watch}>
                Watch log
              </a>
            </>
          )}
          <a aria-current={triaging ? "page" : undefined} href={`/moderate.html?${params}`}>
            Triage
          </a>
        </nav>
      )}
      {triaging ? (
        (owner || access || helper) && <Triage channel={room} />
      ) : watching ? (
        (owner || access) && <WatchLog channel={room} />
      ) : (
        <>
          {owner && <AppealInbox channel={`chat:${broadcastOf(owner)}`} />}
          {owner && <Screening owner={owner} setStatus={setStatus} />}
          {access && <Desk admin={access.admin} setStatus={setStatus} />}
          {access?.admin && <DeckGrant channel={room} />}
          {access?.platform && <ReportList />}
        </>
      )}
    </Shell>
  );
}

function Desk({ admin, setStatus }: { admin: boolean; setStatus: (status: string) => void }) {
  const [{ gatewayUrl, channel }] = useState(() => chatConfig(import.meta.env, location.search));
  const desk = useDesk(gatewayUrl, channel, admin, setStatus);
  const [phrase, setPhrase] = useState("");
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof desk.preview>>>();
  const [busy, setBusy] = useState(false);
  const [slowSeconds, setSlowSeconds] = useState("0");
  const [timeoutSeconds, setTimeoutSeconds] = useState("600");

  const setSlow = (event: FormEvent) => {
    event.preventDefault();
    void desk.act("chat:slow", { seconds: Number(slowSeconds) });
  };

  return (
    <div className="console">
      <section id="channel" aria-labelledby="channel-title">
        <h2 id="channel-title">Chat in {channel}</h2>
        <a
          href={`/desk.html?channel=${encodeURIComponent(channel.replace(/^chat:/, "").replace(/\.hang$/, ""))}`}
        >
          Open mix commands
        </a>
        <RaidStatus channel={channel} />
        <AppealInbox channel={channel} />
        <details>
          <summary>Delete messages by phrase</summary>
          <p>
            Search recent chat from the last five minutes for a literal phrase, ignoring case.
            Preview up to 20 messages. Confirm within one minute.
          </p>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setPlan(undefined);
              try {
                setPlan(await desk.preview(phrase));
              } catch (error) {
                setStatus((error as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              Phrase{" "}
              <input
                required
                maxLength={100}
                disabled={busy}
                value={phrase}
                onChange={(event) => {
                  setPhrase(event.target.value);
                  setPlan(undefined);
                }}
              />
            </label>
            <button type="submit" disabled={busy || !phrase.trim()}>
              Preview deletions
            </button>
          </form>
          {plan &&
            (plan.messages.length === 0 ? (
              <p>No matches</p>
            ) : (
              <>
                <ul aria-label="Planned deletions">
                  {plan.messages.map((m) => (
                    <li key={m.id}>
                      {time(m.received_at_ms)} {m.user}: {m.text}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => {
                    setPlan(undefined);
                    void desk.act("chat:nuke_confirm", { preview: plan.preview });
                  }}
                >
                  Confirm deletion ({plan.messages.length})
                </button>
                <button type="button" onClick={() => setPlan(undefined)}>
                  Cancel
                </button>
              </>
            ))}
        </details>
        <form onSubmit={setSlow}>
          <label>
            Slow mode, seconds{" "}
            <input
              type="number"
              min="0"
              max="600"
              required
              value={slowSeconds}
              onChange={(event) => setSlowSeconds(event.target.value)}
            />
          </label>
          <button type="submit">Set slow mode</button>
        </form>
        <p>
          <label>
            <input
              type="checkbox"
              checked={desk.holdLinks}
              onChange={(event) => {
                desk.setHoldLinks(event.target.checked);
                void desk.act("chat:links", { hold: event.target.checked });
              }}
            />{" "}
            Hold messages with links for review
          </label>
        </p>
        <p>
          <label>
            Time-out length{" "}
            <select
              value={timeoutSeconds}
              onChange={(event) => setTimeoutSeconds(event.target.value)}
            >
              <option value="60">1 minute</option>
              <option value="600">10 minutes</option>
              <option value="3600">1 hour</option>
              <option value="86400">1 day</option>
            </select>
          </label>
        </p>
        <h3>Held for review</h3>
        <ul aria-label="Held for review">
          {desk.queue.map((message) => (
            <li key={message.id}>
              {time(message.received_at_ms)}{" "}
              <button type="button" onClick={() => void desk.open(message.user_id, message.user)}>
                {message.user}
              </button>
              : {message.text} (
              {message.reason !== "classifier"
                ? message.reason
                : `classifier ${message.score?.toFixed(2)}`}
              )
              <button
                type="button"
                onClick={() => void desk.act("chat:approve", { id: message.id })}
              >
                Approve
              </button>
              <button
                type="button"
                onClick={() => void desk.act("chat:reject", { id: message.id })}
              >
                Reject
              </button>
            </li>
          ))}
        </ul>
        <h3>Messages</h3>
        <ul aria-label="Messages">
          {desk.messages.map((message) => (
            <li key={message.id}>
              {time(message.received_at_ms)}{" "}
              <button type="button" onClick={() => void desk.open(message.user_id, message.user)}>
                {message.user}
              </button>
              : {message.text}
              <button
                type="button"
                onClick={() =>
                  void desk.act("chat:delete", { id: message.id, user_id: message.user_id })
                }
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      </section>

      {desk.user && (
        <section id="user" aria-labelledby="user-title">
          <h2 id="user-title">{desk.user.name}</h2>
          <p>
            <button
              type="button"
              onClick={() => desk.against("chat:timeout", { seconds: Number(timeoutSeconds) })}
            >
              Time out
            </button>
            <button type="button" onClick={() => desk.against("chat:ban")}>
              Ban
            </button>
            <button type="button" onClick={() => desk.against("chat:unban")}>
              Unban
            </button>
          </p>
          <h3>Recent messages</h3>
          <ul aria-label="Their messages">
            {desk.history.messages.map((message) => (
              <li key={message.id}>
                {time(message.received_at_ms)} {message.channel}: {message.text}
                <button
                  type="button"
                  onClick={() =>
                    void desk.act("chat:delete", {
                      channel: message.channel,
                      id: message.id,
                      user_id: message.user_id,
                    })
                  }
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
          <h3>Actions against them</h3>
          <ul aria-label="Actions against them">
            {desk.history.actions.map((action, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a replaced list of text lines.
              <li key={`${action.seq}-${i}`}>{describeAction(action)}</li>
            ))}
          </ul>
        </section>
      )}

      {admin && (
        <section id="audit" aria-labelledby="audit-title">
          <h2 id="audit-title">Audit log</h2>
          <ul aria-label="Audit log">
            {desk.audit.actions.map((action, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: log entries are only ever appended.
              <li key={`${action.seq}-${i}`}>{describeAction(action)}</li>
            ))}
          </ul>
          {desk.audit.before ? (
            <button type="button" onClick={() => void desk.readAudit(desk.audit.before)}>
              Older
            </button>
          ) : null}
        </section>
      )}
    </div>
  );
}

function DeckGrant({ channel }: { channel: string }) {
  const path = `/api/channels/${encodeURIComponent(channel)}/deck/ai`;
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api<{ enabled: boolean }>("GET", path).then(
      (data) => {
        if (active) setEnabled(data.enabled);
      },
      (err) => {
        if (active) setError(messageOf(err));
      },
    );
    return () => {
      active = false;
    };
  }, [path]);
  async function change() {
    setBusy(true);
    setError("");
    try {
      await api("PUT", path, { enabled: !enabled });
      setEnabled(!enabled);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2>Deck AI access for {channel}</h2>
      <p>
        The owner must also turn on summaries in deck settings. This allows the deck team to search
        approved headlines through SearXNG and its news providers when configured. Revoking access
        stops searches and cancels queued summaries.
      </p>
      {enabled !== undefined && (
        <button type="button" disabled={busy} onClick={() => void change()}>
          {enabled ? "Revoke AI access" : "Allow AI summaries"}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
