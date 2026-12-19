import { useEffect, useState } from "react";
import { broadcastOf } from "../channel.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";

async function moderators(channel: string, action: string, name?: string): Promise<string[]> {
  const { client } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
  client.connect();
  try {
    return (await client.rpc("chat:moderators", { channel, action, name })).data;
  } finally {
    client.disconnect();
  }
}

export function ChannelModerators({ channel }: { channel: string }) {
  const room = `chat:${broadcastOf(channel)}`;
  const [names, setNames] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [target, setTarget] = useState("");
  useEffect(() => {
    let active = true;
    moderators(room, "list").then(
      (list) => {
        if (active) setNames(list);
      },
      () => {
        if (active) setError("Could not load moderators.");
      },
    );
    return () => {
      active = false;
    };
  }, [room]);
  async function change(action: string, name: string) {
    setBusy(true);
    setError("");
    try {
      setNames(await moderators(room, action, name));
      setTarget("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <h2>Chat moderators</h2>
      <p>Moderators can review messages, change chat modes and ban viewers in this channel.</p>
      <a href={`/moderate?broadcast=${broadcastOf(channel)}`}>Open moderation console</a>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void change("grant", target.trim());
        }}
      >
        <fieldset disabled={!names || busy}>
          <label>
            Moderator name{" "}
            <input required value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>
          <button className="btn fill" type="submit">
            Add moderator
          </button>
          {names?.map((name) => (
            <p key={name}>
              {name}{" "}
              <button className="btn" type="button" onClick={() => void change("remove", name)}>
                Remove {name}
              </button>
            </p>
          ))}
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
