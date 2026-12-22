// The channel's activity log on the desk: what its streamer and their moderators and helpers
// changed, newest first. It reads each time the section opens, so it is current when looked at
// and costs nothing while another section is up.
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { ago, type Entry, type Filter, filters, sentence } from "../activity-log.ts";
import { broadcastOf } from "../channel.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import { ModerationFigures } from "./ModerationFigures.tsx";

interface Page {
  actions: Entry[];
  /** Ask for older entries with this; 0 or absent when there are none. */
  before?: number;
}

async function activity(channel: string, kind: string, before: number): Promise<Page> {
  const { client } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
  client.connect();
  try {
    const { data } = await client.rpc("chat:activity", { channel, kind, before });
    return { actions: data?.actions ?? [], before: data?.before };
  } finally {
    client.disconnect();
  }
}

export function ActivityLog({ channel }: { channel: string }) {
  const room = `chat:${broadcastOf(channel)}`;
  const open = useLocation().hash === "#activity-log";
  const [kind, setKind] = useState<Filter | "">("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [before, setBefore] = useState(0);
  const [status, setStatus] = useState("");
  // Only the latest read may write, so a slow answer cannot replace a newer filter's.
  const latest = useRef(0);

  const read = useCallback(
    async (from: number) => {
      const turn = ++latest.current;
      setStatus("Loading activity…");
      try {
        const page = await activity(room, kind, from);
        if (turn !== latest.current) return;
        setEntries((old) => (from ? [...old, ...page.actions] : page.actions));
        setBefore(page.before ?? 0);
        setStatus("");
      } catch {
        if (turn === latest.current) setStatus("Could not load activity. Try again.");
      }
    },
    [room, kind],
  );
  useEffect(() => {
    if (!open) return;
    setEntries([]);
    setBefore(0);
    void read(0);
  }, [open, read]);

  const now = Date.now();
  return (
    <section>
      <h2>Activity log</h2>
      <p>Changes to your channel by you, your moderators and your helpers, from the past year.</p>
      <ModerationFigures key={channel} channel={channel} />
      <h3>Entries</h3>
      <div className="desk-foot">
        <label>
          Show{" "}
          <select value={kind} onChange={(e) => setKind(e.target.value as Filter | "")}>
            <option value="">Everything</option>
            {Object.entries(filters).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn" onClick={() => void read(0)}>
          Refresh
        </button>
      </div>
      <p role="status">{status}</p>
      {!status && entries.length === 0 && (
        <p>{before ? "Nothing in the latest entries." : "Nothing yet."}</p>
      )}
      <ul>
        {entries.map((entry) => (
          <li key={entry.seq}>
            {sentence(entry)}{" "}
            <time
              className="quiet"
              dateTime={new Date(entry.at_ms).toISOString()}
              title={new Date(entry.at_ms).toLocaleString()}
            >
              {ago(entry.at_ms, now)}
            </time>
          </li>
        ))}
      </ul>
      {before > 0 && (
        <button type="button" className="btn" onClick={() => void read(before)}>
          Show older
        </button>
      )}
    </section>
  );
}
