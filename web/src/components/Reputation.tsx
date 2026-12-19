import { useEffect, useState } from "react";

const path = "/api/admin/reputation";
const reasons = {
  pending: "Awaiting independent review",
  "needs-other-admin": "Another admin must review your ban",
  excluded: "Excluded by an admin",
  confirmed: "Confirmed by an independent admin",
  "same-day": "A newer confirmed ban already counts for this UTC day",
  floor: "Score already reached zero",
};

type Review = {
  version: string;
  score: number | null;
  read_only: boolean;
  bans: {
    source: string;
    channel: string;
    at: string;
    status: keyof typeof reasons;
    points: number;
  }[];
};

export function Reputation({ account }: { account: string }) {
  const [enabled, setEnabled] = useState(false);
  const [name, setName] = useState(account);
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void fetch(path, { method: "HEAD", signal: controller.signal })
      .then((response) => setEnabled(response.ok))
      .catch(() => {});
    return () => controller.abort();
  }, []);

  async function load(change?: { action: "confirm" | "exclude"; source: string }) {
    const url = `${path}/${encodeURIComponent(name)}`;
    setBusy(true);
    setReview(undefined);
    setError("");
    try {
      if (change) {
        const result = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(change),
        });
        if (!result.ok) throw new Error();
      }
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error();
      setReview(await response.json());
    } catch {
      setError("Could not open this review. Check the name and your access, then try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!enabled) return null;
  return (
    <details>
      <summary>Account reputation</summary>
      <p>
        For review priority only. Lower scores need closer review. Each lookup and decision is
        recorded privately.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void load();
        }}
      >
        <label>
          Account name{" "}
          <input
            required
            pattern="[A-Za-z0-9_]{3,25}"
            value={name}
            disabled={busy}
            onChange={(event) => {
              setName(event.target.value);
              setReview(undefined);
              setError("");
            }}
          />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? "Loading…" : "Review account"}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {review && (
        <>
          <h3>
            {name} · {review.score === null ? "Insufficient history" : `${review.score}/100`} ·{" "}
            {review.version}
          </h3>
          <p>
            Only confirm a distinct incident after checking the ban and any appeal. Count at most
            one per UTC day. Excluding a ban removes it from this calculation for good. Neither
            choice changes the ban.
          </p>
          {review.read_only && <p>Another admin must review your account.</p>}
          <ul aria-label="Active bans in the last 90 days">
            {review.bans.map((ban) => (
              <li key={ban.source}>
                <strong>Ban #{ban.source}</strong> in {ban.channel} ·{" "}
                {new Date(ban.at).toLocaleString()}
                <p>
                  {reasons[ban.status]} · {ban.points ? `−${ban.points}` : "0"} points
                </p>
                {!review.read_only && ban.status === "pending" && (
                  <button
                    type="button"
                    onClick={() => void load({ action: "confirm", source: ban.source })}
                  >
                    Confirm incident
                  </button>
                )}
                {!review.read_only && ban.status !== "excluded" && (
                  <button
                    type="button"
                    onClick={() => void load({ action: "exclude", source: ban.source })}
                  >
                    Exclude ban
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}
