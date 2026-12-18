import { type FormEvent, useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";

interface Access {
  enabled: boolean;
  usage: {
    month: string;
    monthly_budget: number;
    monthly_calls: number;
    calls: number;
    input_tokens: number;
    output_tokens: number;
    cost_micros: number;
    total_calls: number;
    total_cost_micros: number;
    mode: "calls" | "cost" | "";
    platform_limit: number;
    pause: string;
  };
}

function dollars(micros: number) {
  const digits = String(micros).padStart(7, "0");
  return `${digits.slice(0, -6)}.${digits.slice(-6)}`;
}

export function DeckGrant({ channel }: { channel: string }) {
  const path = `/api/channels/${encodeURIComponent(channel)}/deck/ai`;
  const [access, setAccess] = useState<Access>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    api<Access>("GET", path).then(
      (data) => {
        if (active) setAccess(data);
      },
      (err) => {
        if (active) setError(messageOf(err));
      },
    );
    return () => {
      active = false;
    };
  }, [path]);

  async function change(
    body?: { enabled: boolean } | { monthly_budget: number; monthly_calls: number },
  ) {
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      if (body) await api("PUT", path, body);
      setAccess(await api<Access>("GET", path));
      setSaved(!!body && "monthly_budget" in body);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const [whole, fractional = ""] = String(fields.get("budget")).split(".");
    const monthly_budget = Number(whole + fractional.padEnd(6, "0"));
    const monthly_calls = Number(fields.get("calls"));
    if (!Number.isSafeInteger(monthly_budget) || !Number.isSafeInteger(monthly_calls)) {
      setError("Enter smaller limits.");
      return;
    }
    void change({ monthly_budget, monthly_calls });
  }

  const usage = access?.usage;
  return (
    <section className="console triage" aria-label="Deck AI">
      <h2>Deck AI access for {channel}</h2>
      <p>
        The owner must also turn on summaries in deck settings. This allows the deck team to search
        approved headlines through SearXNG and its news providers when configured. Revoking access
        stops searches and cancels queued summaries.
      </p>
      {access && usage && (
        <>
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void change({ enabled: !access.enabled })}
            >
              {access.enabled ? "Revoke AI access" : "Allow AI summaries"}
            </button>
            <button type="button" disabled={busy} onClick={() => void change()}>
              Refresh usage
            </button>
          </div>
          <div>
            <h3>Usage for {usage.month} (UTC)</h3>
            <p>
              {channel} · ${dollars(usage.cost_micros)} · {usage.calls} calls · {usage.input_tokens}{" "}
              input tokens · {usage.output_tokens} output tokens
            </p>
            <p>
              Platform · ${dollars(usage.total_cost_micros)} · {usage.total_calls} calls
            </p>
            {usage.mode && (
              <p>
                Platform limit ·{" "}
                {usage.mode === "calls"
                  ? `${usage.platform_limit} calls`
                  : `$${dollars(usage.platform_limit)}`}{" "}
                per month
              </p>
            )}
            {usage.pause && <p>{usage.pause}</p>}
          </div>
          <div>
            <p>
              Paid models use the dollar budget. Free models use the call limit. Zero stops calls.
              Saving limits leaves access unchanged.
            </p>
            <form
              key={`${usage.monthly_budget}/${usage.monthly_calls}`}
              onSubmit={save}
              onChange={() => setSaved(false)}
            >
              <label>
                Monthly channel budget (USD)
                <input
                  name="budget"
                  inputMode="decimal"
                  required
                  pattern="[0-9]+([.][0-9]{1,6})?"
                  title="Enter dollars with up to six decimal places"
                  defaultValue={dollars(usage.monthly_budget)}
                  disabled={busy}
                />
              </label>
              <label>
                Monthly channel call limit
                <input
                  name="calls"
                  inputMode="numeric"
                  required
                  pattern="[0-9]+"
                  defaultValue={usage.monthly_calls}
                  disabled={busy}
                />
              </label>
              <button type="submit" disabled={busy}>
                Save AI limits
              </button>
            </form>
            {saved && <p role="status">AI limits saved.</p>}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
