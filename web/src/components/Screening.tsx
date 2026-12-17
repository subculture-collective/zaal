import { useEffect, useState } from "react";
import { broadcastOf } from "../channel.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";

const fields = [
  ["blocked", "Blocked terms"],
  ["links", "Links"],
  ["capitals", "Capitals"],
] as const;
type Rules = Record<(typeof fields)[number][0], string> & { terms: string[] | null };

async function screening(channel: string, rules?: Rules) {
  const { gatewayUrl } = chatConfig(import.meta.env, "");
  const { client } = await openSession(gatewayUrl);
  try {
    client.connect();
    const { data } = await client.rpc("chat:screening", { channel, rules });
    return data as Rules;
  } finally {
    client.disconnect();
  }
}

export function Screening({
  owner,
  setStatus,
}: {
  owner: string;
  setStatus: (status: string) => void;
}) {
  const channel = `chat:${broadcastOf(owner)}`;
  const [rules, setRules] = useState<Rules>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    screening(channel).then(
      (data) => {
        if (live) setRules(data);
      },
      (error) => {
        if (live) setStatus(error.message);
      },
    );
    return () => {
      live = false;
    };
  }, [channel, setStatus]);
  if (!rules) return null;
  return (
    <section className="panel">
      <h2>Chat screening for {owner}</h2>
      <p>
        The first matching rule wins. Capitals means at least 8 in 10 cased letters are uppercase,
        with at least 10 cased letters. Time-outs last 10 minutes. Moderators review held messages.
      </p>
      <form
        onChange={() => setStatus("")}
        onSubmit={async (event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setSaving(true);
          try {
            const terms = String(form.get("terms"))
              .split("\n")
              .map((term) => term.trim())
              .filter(Boolean);
            await screening(channel, {
              terms,
              blocked: String(form.get("blocked")),
              links: String(form.get("links")),
              capitals: String(form.get("capitals")),
            });
            setStatus("Screening rules saved");
          } catch (error) {
            setStatus((error as Error).message);
          } finally {
            setSaving(false);
          }
        }}
      >
        <fieldset disabled={saving}>
          <label>
            Words or phrases, one per line (up to 50)
            <textarea name="terms" rows={5} defaultValue={rules.terms?.join("\n")} />
          </label>
          {fields.map(([key, label]) => (
            <p key={key}>
              <label>
                {label}{" "}
                <select name={key} defaultValue={rules[key]}>
                  <option value="">Off</option>
                  <option value="hold">Hold for review</option>
                  <option value="delete">Delete</option>
                  <option value="timeout">Time out</option>
                </select>
              </label>
            </p>
          ))}
          <button type="submit">Save screening rules</button>
        </fieldset>
      </form>
    </section>
  );
}
