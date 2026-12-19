import { useCallback, useEffect, useState } from "react";
import { api, fields } from "../account-api.ts";
import { secret } from "./secret.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

const path = "/api/admin/ip-bans";
interface Ban {
  id: string;
  reason: string;
  minutes: number;
  expires_at: string;
}
interface Preview {
  preview: Omit<Ban, "expires_at">;
  scope: string;
  warning: string;
}

export function IPBans() {
  const [active, setActive] = useState<Ban[]>();
  const [pending, setPending] = useState<Preview & { address: string }>();
  const [error, attempt] = useAttempt();
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const result = await api<{ enabled: boolean; bans?: Ban[] }>("GET", path);
    setActive(result.enabled ? result.bans : undefined);
  }, []);
  useEffect(() => {
    void attempt(load);
  }, [attempt, load]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    await attempt(action);
    setBusy(false);
  };
  const change = (action: "confirm" | "revoke", id: string) =>
    run(async () => {
      await api("POST", `${path}/${action}`, { id });
      setPending(undefined);
      await load();
    });

  if (!active) return <FormError message={error} />;
  return (
    <section {...secret("panel")} aria-labelledby="ip-bans-title">
      <h2 id="ip-bans-title">Temporary IP bans</h2>
      {pending ? (
        <>
          <p className="status">
            {pending.address} for {pending.preview.minutes} minutes · {pending.preview.reason}
          </p>
          <p>{pending.scope}</p>
          <p>
            <strong>{pending.warning}</strong>
          </p>
          <p>Confirm within two minutes. The ban starts when you confirm.</p>
          <div className="actions">
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => change("confirm", pending.preview.id)}
            >
              Confirm ban
            </button>
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => setPending(undefined)}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <form
          className="emote-form"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const { address, minutes, reason } = fields(event.currentTarget);
            void run(async () => {
              const result = await api<Preview>("POST", `${path}/preview`, {
                address,
                minutes: Number(minutes),
                reason,
              });
              setPending({ ...result, address });
            });
          }}
        >
          <label>
            Exact IPv4 or IPv6 address
            <input className="mono" name="address" required disabled={busy} spellCheck={false} />
          </label>
          <label>
            Minutes (5 to 1440)
            <input type="number" min={5} max={1440} name="minutes" required disabled={busy} />
          </label>
          <label>
            Reason
            <select name="reason" required disabled={busy} defaultValue="">
              <option value="">Choose a reason</option>
              <option>Repeated harassment</option>
              <option>Repeated spam</option>
              <option>Repeated ban evasion</option>
            </select>
          </label>
          <button className="btn" disabled={busy} type="submit">
            Preview ban
          </button>
        </form>
      )}
      <FormError message={error} />
      <h3>Active bans</h3>
      {active.length === 0 && <p>No active IP bans.</p>}
      <ul className="passkeys">
        {active.map((ban) => (
          <li key={ban.id}>
            <span>
              {ban.reason} · {ban.minutes} minutes · expires{" "}
              {new Date(ban.expires_at).toLocaleString()} · {ban.id}
            </span>
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => change("revoke", ban.id)}
            >
              Lift ban
            </button>
          </li>
        ))}
      </ul>
      <button className="btn" type="button" disabled={busy} onClick={() => run(load)}>
        Refresh bans
      </button>
    </section>
  );
}
