// The two lists of people a streamer picks by name: chat moderators and VIPs.
import { useEffect, useState } from "react";
import { broadcastOf } from "../channel.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";

async function grants(channel: string, action: string, name?: string): Promise<string[]> {
  const { client } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
  client.connect();
  try {
    return (await client.rpc("chat:moderators", { channel, action, name })).data;
  } finally {
    client.disconnect();
  }
}

interface List {
  title: string;
  about: string;
  field: string;
  add: string;
  remove: (name: string) => string;
  /** The chat:moderators actions that read and change this list. */
  actions: { list: string; grant: string; remove: string };
}

const MODERATORS: List = {
  title: "Chat moderators",
  about: "Moderators can review messages, change chat modes and ban viewers in this channel.",
  field: "Moderator name",
  add: "Add moderator",
  remove: (name) => `Remove ${name}`,
  actions: { list: "list", grant: "grant", remove: "remove" },
};

const VIPS: List = {
  title: "VIPs",
  about:
    "VIPs get a badge in chat and skip slow mode, link holding and followers-only chat. They cannot moderate.",
  field: "VIP name",
  add: "Add VIP",
  remove: (name) => `Remove VIP ${name}`,
  actions: { list: "vips", grant: "vip", remove: "unvip" },
};

export function ChannelModerators({ channel }: { channel: string }) {
  return (
    <NameList channel={channel} list={MODERATORS}>
      <a href={`/moderate?broadcast=${broadcastOf(channel)}`}>Open moderation console</a>
    </NameList>
  );
}

export function ChannelVIPs({ channel }: { channel: string }) {
  return <NameList channel={channel} list={VIPS} />;
}

function NameList({
  channel,
  list,
  children,
}: {
  channel: string;
  list: List;
  children?: React.ReactNode;
}) {
  const room = `chat:${broadcastOf(channel)}`;
  const [names, setNames] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [target, setTarget] = useState("");
  useEffect(() => {
    let active = true;
    grants(room, list.actions.list).then(
      (found) => {
        if (active) setNames(found);
      },
      () => {
        if (active) setError(`Could not load ${list.title.replace("Chat ", "")}.`);
      },
    );
    return () => {
      active = false;
    };
  }, [room, list]);
  async function change(action: string, name: string) {
    setBusy(true);
    setError("");
    try {
      setNames(await grants(room, action, name));
      setTarget("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <h2>{list.title}</h2>
      <p>{list.about}</p>
      {children}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void change(list.actions.grant, target.trim());
        }}
      >
        <fieldset disabled={!names || busy}>
          <label>
            {list.field}{" "}
            <input required value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>
          <button className="btn fill" type="submit">
            {list.add}
          </button>
          {names?.map((name) => (
            <p key={name}>
              {name}{" "}
              <button
                className="btn"
                type="button"
                onClick={() => void change(list.actions.remove, name)}
              >
                {list.remove(name)}
              </button>
            </p>
          ))}
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
