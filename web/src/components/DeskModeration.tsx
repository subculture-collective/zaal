// Moderation on the producer desk, so a streamer need not leave it: the messages held for
// review, the actions seen since the desk opened and the ban appeals. The calls and the rights
// are the moderator console's (Moderate.tsx).

import { useState } from "react";
import { chatConfig } from "../config.ts";
import { describeAction } from "../moderation.ts";
import { filterLog, LOG_FILTERS, type LogFilter } from "../session-log.ts";
import { AppealInbox } from "./Appeals.tsx";
import { HeldQueue, TimeoutLength, UserCard } from "./ModerationPieces.tsx";
import { useDesk } from "./useDesk.ts";
import "../styles/moderate.css";

export function DeskModeration({ broadcast }: { broadcast: string }) {
  const channel = `chat:${broadcast}`;
  const [status, setStatus] = useState("Connecting to chat…");
  const desk = useDesk(chatConfig(import.meta.env, "").gatewayUrl, channel, false, setStatus);
  const [timeoutSeconds, setTimeoutSeconds] = useState("600");
  return (
    <div className="producer mod-panel">
      <div>
        <section aria-labelledby="held-title">
          <h2 id="held-title">Held for review</h2>
          <p role="status" className="quiet">
            {status}
          </p>
          {desk.queue.length === 0 && <p>No messages are waiting.</p>}
          <HeldQueue desk={desk} />
          <TimeoutLength seconds={timeoutSeconds} onChange={setTimeoutSeconds} />
        </section>
        <UserCard desk={desk} timeoutSeconds={Number(timeoutSeconds)} />
      </div>
      <div>
        <ActionLog actions={desk.seen} />
        <section aria-labelledby="appeals-title">
          <h2 id="appeals-title">Appeal inbox</h2>
          <AppealInbox channel={channel} />
        </section>
      </div>
    </div>
  );
}

function ActionLog({ actions }: { actions: ReturnType<typeof useDesk>["seen"] }) {
  const [filter, setFilter] = useState<LogFilter>("all");
  const shown = filterLog(actions, filter);
  return (
    <section aria-labelledby="log-title">
      <h2 id="log-title">Moderator actions</h2>
      <p className="quiet">
        What moderators did while this desk was open, and the past actions against anyone you open
        here. Older actions are not listed.
      </p>
      <label>
        Show
        <select value={filter} onChange={(event) => setFilter(event.target.value as LogFilter)}>
          {LOG_FILTERS.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {shown.length === 0 && <p>No actions to show.</p>}
      <ul aria-label="Moderator actions">
        {shown.map((action) => (
          <li key={`${action.type}-${action.at_ms}-${action.id ?? action.user_id ?? ""}`}>
            {describeAction({
              ...action,
              moderator: action.moderator || "A moderator",
              user: action.user || (action.user_id ? "a viewer" : undefined),
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}
