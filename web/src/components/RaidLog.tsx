import { useCallback, useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";

interface Peer {
  name: string;
  incoming: number;
  outgoing: number;
  last_in: string | null;
  last_out: string | null;
  last: string;
  tags: string[];
  notes: string;
}
interface Log {
  channels: Peer[];
  recent: {
    id: number;
    at: string;
    name: string;
    direction: string;
    viewers: number;
    category: string;
    title: string;
    manual: boolean;
  }[];
}
const path = "/api/channel/raid-log";
export function useRaidLog() {
  const [log, setLog] = useState<Log>({ channels: [], recent: [] });
  const [notice, setNotice] = useState("");
  const refresh = useCallback(
    () => api<Log>("GET", path).then(setLog, (e) => setNotice(messageOf(e))),
    [],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  async function save(method: string, data: unknown) {
    try {
      await api(method, path, data);
      setNotice("Raid log saved.");
      await refresh();
    } catch (e) {
      setNotice(messageOf(e));
    }
  }
  return {
    channels: log.channels,
    refresh,
    details: (
      <details
        onToggle={(e) => {
          if (e.currentTarget.open) void refresh();
        }}
      >
        <summary>Raid log</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fields = Object.fromEntries(new FormData(e.currentTarget));
            void save("POST", {
              ...fields,
              name: String(fields.name).trim().toLowerCase(),
              viewers: Number(fields.viewers),
            });
          }}
        >
          <label>
            Channel
            <input required name="name" />
          </label>
          <label>
            Direction
            <select name="direction">
              <option value="in">Incoming</option>
              <option value="out">Outgoing</option>
            </select>
          </label>
          <label>
            Viewers
            <input name="viewers" type="number" min="0" required />
          </label>
          <label>
            Title
            <input name="title" />
          </label>
          <label>
            Category
            <input name="category" />
          </label>
          <button className="btn" type="submit">
            Log manual raid
          </button>
        </form>
        <p role="status">{notice}</p>
        {log.channels.map((p) => (
          <form
            key={p.name}
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void save("PUT", {
                name: p.name,
                tags: String(data.get("tags")).split(","),
                notes: data.get("notes"),
              });
            }}
          >
            <strong>{p.name}</strong>
            <p>
              {p.incoming} in {p.last_in && `(last ${new Date(p.last_in).toLocaleString()})`} ·{" "}
              {p.outgoing} out {p.last_out && `(last ${new Date(p.last_out).toLocaleString()})`}
            </p>
            <label>
              Tags for {p.name} (comma separated)
              <input name="tags" defaultValue={p.tags.join(", ")} />
            </label>
            <label>
              Notes for {p.name}
              <textarea name="notes" defaultValue={p.notes} />
            </label>
            <button type="submit" className="btn">
              Save {p.name}
            </button>
          </form>
        ))}
        <h3>Recent raids</h3>
        <ol>
          {log.recent.map((r) => (
            <li key={r.id}>
              {new Date(r.at).toLocaleString()} · {r.direction === "in" ? "From" : "To"} {r.name} ·{" "}
              {r.viewers} viewers {r.title} {r.category} {r.manual && "(manual)"}
            </li>
          ))}
        </ol>
      </details>
    ),
  };
}
