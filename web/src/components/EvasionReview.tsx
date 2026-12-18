import { useEffect, useState } from "react";
import { ApiError, api } from "../account-api.ts";
import { secret } from "./secret.ts";

interface Review {
  id: string;
  channel: string;
  original: string;
  candidate: string;
  banned_at: string;
  created_at: string;
  posted_at: string;
  expires_at: string;
}

const unavailable = "Review queue unavailable. Retrying shortly.";
const path = "/api/admin/evasion";
const date = (value: string) => new Date(value).toLocaleString();

export function EvasionReview() {
  const [items, setItems] = useState<Review[]>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (busy) return;
    let active = true;
    let timer: number;
    async function refresh() {
      try {
        const rows = await api<Review[]>("GET", path);
        if (!active) return;
        const now = Date.now();
        const open = rows.filter((row) => Date.parse(row.expires_at) > now);
        setItems(open);
        setStatus((previous) => (previous === unavailable ? "" : previous));
        const delay = Math.min(30000, ...open.map((row) => Date.parse(row.expires_at) - now));
        timer = window.setTimeout(refresh, delay);
      } catch (error) {
        if (!active) return;
        setItems(undefined);
        if (error instanceof ApiError && [401, 403, 404].includes(error.status ?? 0)) {
          setStatus("");
          return;
        }
        setStatus(unavailable);
        timer = window.setTimeout(refresh, 30000);
      }
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [busy]);

  async function decide(id: string, decision: "dismiss" | "confirm") {
    setBusy(true);
    setStatus("");
    try {
      await api("POST", path, { id, decision });
      setStatus(
        decision === "dismiss" ? "Case dismissed." : "Confirmation recorded. No action taken.",
      );
    } catch (error) {
      setStatus(
        error instanceof ApiError && error.status === 409
          ? "The evidence changed or someone already reviewed this case."
          : "Could not verify the decision. Check the refreshed queue.",
      );
    } finally {
      setItems(undefined);
      setBusy(false);
    }
  }

  if (!items && !status) return null;
  return (
    <section {...secret()} aria-labelledby="evasion-title">
      <h2 id="evasion-title">Possible ban evasion</h2>
      <p role="status">{status}</p>
      {items?.length === 0 && <p>No open cases.</p>}
      {items && items.length > 0 && (
        <>
          <p>
            These accounts requested chat access from the same address. The new account added digits
            to the banned name and posted in the same room. Shared networks and similar names can
            mislead. We cannot tell who posted or which address carried the message.
          </p>
          <p>
            Investigate before confirming. Both choices close the case and record your decision for
            24 hours. Neither changes access or reputation.
          </p>
          {items.map((row) => (
            <article key={row.id}>
              <h3>
                {row.candidate} in {row.channel}
              </h3>
              <p>
                {row.original} was banned here on {date(row.banned_at)}. The ban is still active.
              </p>
              <p>
                Account created {date(row.created_at)}. Posted {date(row.posted_at)}. Review expires{" "}
                {date(row.expires_at)}.
              </p>
              <button type="button" disabled={busy} onClick={() => decide(row.id, "dismiss")}>
                Dismiss
              </button>{" "}
              <button type="button" disabled={busy} onClick={() => decide(row.id, "confirm")}>
                Confirm suspicion
              </button>
            </article>
          ))}
        </>
      )}
    </section>
  );
}
