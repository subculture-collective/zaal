import { useEffect, useState } from "react";
import { broadcastOf } from "../channel.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";

const fields = [
  ["blocked", "Blocked terms"],
  ["links", "Links"],
  ["capitals", "Capitals"],
] as const;
const limits = [
  ["rate", "Messages per 10 seconds"],
  ["repeats", "Identical messages per 10 seconds"],
  ["mentions", "Mentions per message"],
] as const;
type Limit = { max: number; action: string };
type Rules = Partial<Record<(typeof limits)[number][0], Limit>> &
  Record<(typeof fields)[number][0], string> & {
    terms: string[] | null;
    raid_threshold: number;
    raid_seconds: number;
    verified?: { who: string; days?: number };
  };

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

/** The confirmed-email rule the form asks for; the age is sent only for younger accounts. */
function verifiedRule(form: FormData) {
  const who = String(form.get("verified") ?? "");
  return who === "new" ? { who, days: Number(form.get("verifiedDays")) } : { who };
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
        The first enforcing rule wins. Capitals means at least 8 in 10 cased letters are uppercase,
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
              ...Object.fromEntries(
                limits.map(([key]) => {
                  const action = String(form.get(key));
                  return [key, { action, max: action ? Number(form.get(`${key}Max`)) : 0 }];
                }),
              ),
              raid_threshold: Number(form.get("raid_threshold")),
              raid_seconds: Number(form.get("raid_seconds")),
              terms,
              blocked: String(form.get("blocked")),
              links: String(form.get("links")),
              capitals: String(form.get("capitals")),
              verified: verifiedRule(form),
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
                  <option value="log">Log only</option>
                  <option value="hold">Hold for review</option>
                  <option value="delete">Delete</option>
                  <option value="timeout">Time out</option>
                </select>
              </label>
            </p>
          ))}
          <h3>Spam limits</h3>
          <p>
            Each limit applies per viewer. The first enforcing limit wins. See all log-only matches
            on the <a href="/desk">producer desk</a>.
          </p>
          {limits.map(([key, label]) => (
            <p key={key}>
              <label>
                {label}{" "}
                <input
                  type="number"
                  min="1"
                  max="100"
                  required
                  name={`${key}Max`}
                  defaultValue={rules[key]?.max || 5}
                />
              </label>{" "}
              <select
                aria-label={`${label} action`}
                name={key}
                defaultValue={rules[key]?.action ?? ""}
              >
                <option value="">Off</option>
                <option value="hold">Hold for review</option>
                <option value="delete">Delete</option>
                <option value="timeout">Time out</option>
                <option value="log">Log only</option>
              </select>
            </p>
          ))}
          <h3>Raid mode</h3>
          <p>
            Count distinct first-time chatters and accounts under a day old. Above the threshold,
            chat requires a follow and a day-old account, with at least ten seconds between
            messages. Moderators can also use /raidmode and /raidmode off.
          </p>
          <label>
            New chatters per minute (0 disables automatic protection){" "}
            <input
              type="number"
              name="raid_threshold"
              required
              min={0}
              max={10000}
              defaultValue={rules.raid_threshold ?? 0}
            />
          </label>
          <label>
            Protection duration in seconds{" "}
            <input
              type="number"
              name="raid_seconds"
              required
              min={1}
              max={86400}
              defaultValue={rules.raid_seconds || 600}
            />
          </label>
          <h3>Confirmed email</h3>
          <p>
            Ask chatters to have confirmed their email address before they send. You, your
            moderators and admins are never asked. A refused chatter is told why and offered a new
            confirmation link.
          </p>
          <label>
            Who must have a confirmed email{" "}
            <select name="verified" defaultValue={rules.verified?.who ?? ""}>
              <option value="">Nobody</option>
              <option value="all">Every chatter</option>
              <option value="new">Accounts younger than the age below</option>
              <option value="first">Anyone sending their first message here</option>
            </select>
          </label>
          <label>
            Account age in days, for younger accounts{" "}
            <input
              type="number"
              name="verifiedDays"
              required
              min={1}
              max={90}
              defaultValue={rules.verified?.days || 7}
            />
          </label>
          <button type="submit">Save screening rules</button>
        </fieldset>
      </form>
    </section>
  );
}
