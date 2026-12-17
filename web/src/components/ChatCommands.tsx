import { useEffect, useState } from "react";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";

type Commands = { prefix: string; lines: string };

async function request(channel: string, commands?: Commands): Promise<Commands> {
  const { client } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
  client.connect();
  try {
    const result = await client.rpc("chat:commands", { channel: `chat:${channel}.hang`, commands });
    return result.data;
  } finally {
    client.disconnect();
  }
}

export function ChatCommands({ channel }: { channel: string }) {
  const [rules, setRules] = useState<Commands>();
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    setRules(undefined);
    setNotice("");
    request(channel).then(
      (data) => {
        if (active) setRules(data);
      },
      () => {
        if (active) setNotice("Could not load chat commands.");
      },
    );
    return () => {
      active = false;
    };
  }, [channel]);
  return (
    <section>
      <h2>Chat commands</h2>
      {rules && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setSaving(true);
            try {
              await request(channel, rules);
              setNotice("Chat commands saved.");
            } catch (err) {
              setNotice(
                err instanceof Error
                  ? err.message
                  : "Could not save chat commands. Check the prefix and replies.",
              );
            } finally {
              setSaving(false);
            }
          }}
        >
          <fieldset disabled={saving}>
            <label>
              Command prefix
              <select
                value={rules.prefix}
                onChange={(e) => setRules({ ...rules, prefix: e.target.value })}
              >
                {Array.from("!?#.$%+-~", (p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <p>
              Enter one name and reply per line, without the prefix. Use 1–32 lowercase letters,
              digits or hyphens for names. Replies can use $(user), $(query) and $(1) through $(9).
            </p>
            <label>
              Command replies
              <textarea
                rows={6}
                placeholder="hello Welcome, $(user)!"
                value={rules.lines}
                onChange={(e) => setRules({ ...rules, lines: e.target.value })}
              />
            </label>
            <button type="submit">Save chat commands</button>
          </fieldset>
        </form>
      )}
      <p aria-live="polite">{notice}</p>
    </section>
  );
}
