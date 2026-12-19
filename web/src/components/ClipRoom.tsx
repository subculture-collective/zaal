import { type FormEvent, useEffect, useState } from "react";
import { api } from "../account-api.ts";
import { ClipQueue } from "./ClipQueue.tsx";

interface Room {
  open: boolean;
  automatic: boolean;
  ends_at: string | null;
}

const path = "/api/me/cliproom";

function localTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}

function status(room?: Room) {
  if (!room) return "Checking room…";
  if (!room.open) return "Submissions closed.";
  if (!room.ends_at) return "Open until you close it.";
  return `Open until ${new Date(room.ends_at).toLocaleString()}`;
}

export function ClipRoom() {
  const [room, setRoom] = useState<Room>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);

  // A chat command can change the window while the desk is open.
  useEffect(() => {
    if (saving) return;
    let stopped = false;
    let timer: number;
    async function refresh() {
      try {
        const result = await api<Room>("GET", path);
        if (stopped) return;
        setRoom(result);
        setOffline(false);
      } catch {
        if (!stopped) setOffline(true);
      }
      if (!stopped) timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [saving]);

  async function save(settings: Partial<Room>) {
    setSaving(true);
    setError("");
    try {
      setRoom(await api<Room>("PUT", path, settings));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const end = String(data.get("end"));
    void save({
      open: true,
      automatic: data.get("approval") === "auto",
      ends_at: end ? new Date(end).toISOString() : null,
    });
  }

  return (
    <section className="clip-room" aria-label="Clip room">
      <h2>Clip room</h2>
      <p role="status">{offline ? "Clip room status unavailable." : status(room)}</p>
      {room && (
        <form key={JSON.stringify(room)} onSubmit={open}>
          <fieldset disabled={saving}>
            <label>
              Clip approval
              <select name="approval" defaultValue={room.automatic ? "auto" : "manual"}>
                <option value="manual">Manual</option>
                <option value="auto">Automatic</option>
              </select>
            </label>
            <label>
              End time (optional, local)
              <input
                type="datetime-local"
                step="1"
                name="end"
                defaultValue={localTime(room.ends_at)}
              />
            </label>
            <button className="btn fill" type="submit">
              {room.open ? "Update room" : "Open room"}
            </button>{" "}
            {room.open && (
              <button className="btn" type="button" onClick={() => void save({ open: false })}>
                Close room
              </button>
            )}
          </fieldset>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      <p>
        <a href="/cliproom.html?setup=1" target="_blank" rel="noreferrer">
          Pair clip room browser source
        </a>
      </p>
      <ClipQueue />
    </section>
  );
}
