// The held-message queue and the card for one chatter, shared by the moderator console
// (Moderate.tsx) and the desk's panels (DeskModeration.tsx).

import { describeAction, time } from "../moderation.ts";
import type { useDesk } from "./useDesk.ts";

type Desk = ReturnType<typeof useDesk>;

export function HeldQueue({ desk }: { desk: Desk }) {
  return (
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
          <button type="button" onClick={() => void desk.act("chat:approve", { id: message.id })}>
            Approve
          </button>
          <button type="button" onClick={() => void desk.act("chat:reject", { id: message.id })}>
            Reject
          </button>
        </li>
      ))}
    </ul>
  );
}

export function TimeoutLength({
  seconds,
  onChange,
}: {
  seconds: string;
  onChange: (seconds: string) => void;
}) {
  return (
    <p>
      <label>
        Time-out length{" "}
        <select value={seconds} onChange={(event) => onChange(event.target.value)}>
          <option value="60">1 minute</option>
          <option value="600">10 minutes</option>
          <option value="3600">1 hour</option>
          <option value="86400">1 day</option>
        </select>
      </label>
    </p>
  );
}

/** The open chatter's messages and the actions against them; nothing until one is opened. */
export function UserCard({ desk, timeoutSeconds }: { desk: Desk; timeoutSeconds: number }) {
  if (!desk.user) return null;
  return (
    <section id="user" aria-labelledby="user-title">
      <h2 id="user-title">{desk.user.name}</h2>
      <p>
        <button
          type="button"
          onClick={() => desk.against("chat:timeout", { seconds: timeoutSeconds })}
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
  );
}
