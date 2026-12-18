import { useEffect, useState } from "react";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import { type Action, describeAction, type UserHistory } from "../moderation.ts";

type Appeal = {
  user: string;
  user_id: string;
  text: string;
  decision?: string;
  reply?: string;
  at_ms: number;
  until_ms?: number;
};
type Status = { banned: boolean; pending: boolean; next_ms: number; cases: Appeal[] };
type Review = Appeal & { id: number; entry?: Action; history: UserHistory };

async function call<T>(method: string, channel: string, args: object = {}): Promise<T> {
  const { client, name } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
  if (!name) throw new Error("Sign in to review appeals.");
  try {
    client.connect();
    const { data } = await client.rpc(method, { channel, ...args });
    return data;
  } finally {
    client.disconnect();
  }
}

export function MyAppeals({ channel }: { channel: string }) {
  const [state, set] = useState<Status>();
  const [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    void call<Status>("chat:appeal", channel).then(
      (data) => {
        if (live) set(data);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [channel]);
  if (!state || (!state.banned && !state.cases.length)) return null;
  return (
    <section className="panel">
      <h2>Chat ban appeals</h2>
      {state.cases.map((a) => (
        <p key={a.at_ms}>
          {new Date(a.at_ms).toLocaleString()} · {a.text} — {a.decision ?? "Awaiting review"}{" "}
          {a.until_ms && <>until {new Date(a.until_ms).toLocaleString()}</>}{" "}
          {a.reply && <>Reply: {a.reply}</>}
        </p>
      ))}
      {state.banned &&
        !state.pending &&
        (state.next_ms > Date.now() ? (
          <p>You can appeal again on {new Date(state.next_ms).toLocaleString()}.</p>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const text = new FormData(e.currentTarget).get("text");
              try {
                set(await call<Status>("chat:appeal", channel, { action: "submit", text }));
                fail("");
              } catch (err) {
                fail((err as Error).message);
              }
            }}
          >
            <label>
              Appeal your chat ban <input name="text" required maxLength={500} />
            </label>
            <button type="submit">Send appeal</button>
          </form>
        ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function AppealInbox({ channel }: { channel: string }) {
  const [rows, set] = useState<Review[]>([]);
  const [message, show] = useState("");
  async function load() {
    try {
      const data = await call<Review[]>("chat:appeals", channel);
      set(data);
      show(data.length ? "" : "No open appeals.");
    } catch (err) {
      show((err as Error).message);
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary>Ban appeals</summary>
      <button type="button" onClick={load}>
        Refresh appeals
      </button>
      <p aria-live="polite">{message}</p>
      {rows.map((a) => (
        <article key={a.id}>
          <h3>{a.user}</h3>
          <p>{a.entry ? describeAction(a.entry) : "Ban entry no longer in the audit log."}</p>
          <blockquote>{a.text}</blockquote>
          <details>
            <summary>Channel history</summary>
            {a.history.messages.map((m) => (
              <p key={m.id}>
                {new Date(m.received_at_ms).toLocaleString()} · {m.text}
              </p>
            ))}
            {a.history.actions.map((item) => (
              <p key={item.seq}>{describeAction(item)}</p>
            ))}
          </details>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                await call("chat:appeals", channel, {
                  user_id: a.user_id,
                  appeal_id: a.id,
                  action: form.get("action"),
                  text: form.get("text"),
                  seconds: Number(form.get("seconds")),
                });
                await load();
              } catch (err) {
                show((err as Error).message);
              }
            }}
          >
            <label>
              Decision{" "}
              <select name="action">
                <option value="keep">Keep ban</option>
                <option value="unban">Unban</option>
                <option value="shorten">Shorten to a time-out</option>
              </select>
            </label>
            <label>
              Seconds if shortened{" "}
              <input type="number" name="seconds" min={1} max={1209600} defaultValue={600} />
            </label>
            <label>
              Reply to {a.user} <input name="text" required maxLength={500} />
            </label>
            <button type="submit">Send decision</button>
          </form>
        </article>
      ))}
    </details>
  );
}
