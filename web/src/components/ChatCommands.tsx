import { useEffect, useState } from "react";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";

type APIValue = { name: string; url: string; field: string; timeoutMs: number; maxBytes: number };
type Commands = { clip?: string; prefix: string; lines: string; api?: APIValue[] };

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
  const api = rules?.api ?? [];
  function change(index: number, patch: Partial<APIValue>) {
    if (rules)
      setRules({
        ...rules,
        api: api.map((item, i) => (i === index ? { ...item, ...patch } : item)),
      });
  }
  return (
    <section className="panel">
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
            <label>
              Clip room command
              <input
                value={rules.clip ?? "clip"}
                placeholder="clip"
                maxLength={32}
                pattern="[a-z0-9\-]{1,32}"
                onChange={(e) => setRules({ ...rules, clip: e.target.value })}
              />
            </label>
            <p>
              Viewers send !{rules.clip || "clip"} followed by a link. Leave blank to use !clip.
              This command takes priority over a custom reply.
            </p>
            <h3>API variables</h3>
            <p>
              Use one variable per reply, such as $(api:score). Enter a public HTTP or HTTPS URL
              without credentials, query parameters or redirects. Never include secrets. The
              selected top-level JSON string or number appears in chat. Failed requests skip the
              reply.
            </p>
            {api.map((item, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: All inputs are controlled and rows have no local state.
              <fieldset key={i}>
                <legend>Variable {i + 1}</legend>
                <label>
                  Name
                  <input
                    required
                    pattern="[a-z0-9\-]{1,32}"
                    value={item.name}
                    onChange={(e) => change(i, { name: e.target.value })}
                  />
                </label>
                <label>
                  URL
                  <input
                    required
                    type="url"
                    value={item.url}
                    onChange={(e) => change(i, { url: e.target.value })}
                  />
                </label>
                <label>
                  JSON field
                  <input
                    required
                    pattern="[a-zA-Z0-9_\-]{1,64}"
                    value={item.field}
                    onChange={(e) => change(i, { field: e.target.value })}
                  />
                </label>
                <label>
                  Timeout (ms)
                  <input
                    required
                    type="number"
                    min={100}
                    max={3000}
                    value={item.timeoutMs}
                    onChange={(e) => change(i, { timeoutMs: Number(e.target.value) })}
                  />
                </label>
                <label>
                  Response limit (bytes)
                  <input
                    required
                    type="number"
                    min={1}
                    max={16384}
                    value={item.maxBytes}
                    onChange={(e) => change(i, { maxBytes: Number(e.target.value) })}
                  />
                </label>
                <button
                  className="btn"
                  type="button"
                  onClick={() => setRules({ ...rules, api: api.filter((_, j) => i !== j) })}
                >
                  Remove variable
                </button>
              </fieldset>
            ))}
            <button
              className="btn"
              type="button"
              disabled={api.length >= 8}
              onClick={() =>
                setRules({
                  ...rules,
                  api: [...api, { name: "", url: "", field: "", timeoutMs: 1000, maxBytes: 4096 }],
                })
              }
            >
              Add API variable
            </button>
            <button className="btn fill" type="submit">
              Save chat commands
            </button>
          </fieldset>
        </form>
      )}
      <p aria-live="polite">{notice}</p>
    </section>
  );
}
