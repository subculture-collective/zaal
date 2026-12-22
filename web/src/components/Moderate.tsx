// The moderator console: a channel's messages as they arrive, the messages held for review, each
// user's recent messages and the actions against them, one-click delete, time-out, ban and unban,
// the chat modes, and for admins the audit log. The calls are described in
// deploy/chat/README.md#moderator-console.

import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import { describeAction, time } from "../moderation.ts";
import { DeckGrant } from "./DeckGrant.tsx";
import "../styles/moderate.css";
import "../styles/channel.css";
import { broadcastOf, channelOf } from "../channel.ts";
import { AppealInbox } from "./Appeals.tsx";
import { EvasionReview } from "./EvasionReview.tsx";
import { Warnings } from "./FlagSharing.tsx";
import { HeldQueue, TimeoutLength, UserCard } from "./ModerationPieces.tsx";
import { ModerationSettings } from "./ModerationSettings.tsx";
import { RaidStatus } from "./RaidStatus.tsx";
import { ReportList } from "./ReportList.tsx";
import { Reputation } from "./Reputation.tsx";
import { Triage, triagePath } from "./Triage.tsx";
import { useDesk } from "./useDesk.ts";
import { WatchLog } from "./WatchLog.tsx";

interface Access {
  admin: boolean;
  platform: boolean;
  /** The console is on the signed-in streamer's own channel. */
  own: boolean;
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
          const { channel } = chatConfig(import.meta.env, location.search);
          const own = role === "streamer" && channel === `chat:${broadcastOf(name)}`;
          setAccess({ admin: role === "admin", platform, own });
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
  const main = `/moderate?${params}`;
  params.set("tab", "watch");
  const watch = `/moderate?${params}`;
  params.set("tab", "triage");
  return (
    <>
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
          <a aria-current={triaging ? "page" : undefined} href={`/moderate?${params}`}>
            Triage
          </a>
        </nav>
      )}
      {(owner || access) && !triaging && <Warnings channel={room} />}
      {access?.admin && !triaging && <Warnings channel={room} admin />}
      {triaging ? (
        (owner || access || helper) && <Triage channel={room} />
      ) : watching ? (
        (owner || access) && <WatchLog channel={room} />
      ) : (
        <>
          {owner && <AppealInbox channel={`chat:${broadcastOf(owner)}`} />}
          {(owner || access?.own) && (
            <p>
              Screening rules and chat modes are in{" "}
              <a href="/desk#mod-settings">Moderation settings</a> on your producer desk.
            </p>
          )}
          {access && !access.own && (
            <ModerationSettings
              channel={chatConfig(import.meta.env, location.search).channel}
              owner={false}
            />
          )}
          {access && <Desk admin={access.admin} setStatus={setStatus} />}
          {access?.admin && <EvasionReview />}
          {access?.admin && <DeckGrant key={room} channel={room} />}
          {access?.platform && <ReportList />}
        </>
      )}
    </>
  );
}

interface DeskProps {
  admin: boolean;
  setStatus: Dispatch<SetStateAction<string>>;
}

function Desk({ admin, setStatus }: DeskProps) {
  const [{ gatewayUrl, channel }] = useState(() => chatConfig(import.meta.env, location.search));
  const desk = useDesk(gatewayUrl, channel, admin, setStatus);
  const [phrase, setPhrase] = useState("");
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof desk.preview>>>();
  const [busy, setBusy] = useState(false);
  const [timeoutSeconds, setTimeoutSeconds] = useState("600");

  return (
    <div className="console">
      <section id="channel" aria-labelledby="channel-title">
        {admin && <Reputation key={desk.user?.id} account={desk.user?.name ?? ""} />}
        <h2 id="channel-title">Chat in {channel}</h2>
        <a
          href={`/desk?channel=${encodeURIComponent(channel.replace(/^chat:/, "").replace(/\.hang$/, ""))}`}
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
        <TimeoutLength seconds={timeoutSeconds} onChange={setTimeoutSeconds} />
        <h3>Held for review</h3>
        <HeldQueue desk={desk} />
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

      <UserCard desk={desk} timeoutSeconds={Number(timeoutSeconds)} />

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
