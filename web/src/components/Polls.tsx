import { useEffect, useRef, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { castVote, followPoll, type Poll, startPoll } from "../polls.ts";

export function PollDesk({ channel, owner = true }: { channel: string; owner?: boolean }) {
  const [allowed, setAllowed] = useState<boolean | undefined>(owner ? true : undefined);
  useEffect(() => {
    if (owner) return;
    void api("GET", `/api/polls/${encodeURIComponent(channel)}/manage`).then(
      () => setAllowed(true),
      () => setAllowed(false),
    );
  }, [channel, owner]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  if (!allowed)
    return (
      <p>
        {allowed === false
          ? "You need permission to run polls in this channel."
          : "Checking poll access…"}
      </p>
    );
  return (
    <section>
      <h2>Poll</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          setBusy(true);
          try {
            await startPoll(channel, {
              question: String(data.get("question")),
              choices: String(data.get("choices"))
                .split("\n")
                .map((c) => c.trim())
                .filter(Boolean),
              seconds: Number(data.get("seconds")),
              cost: Number(data.get("cost")),
            });
            setMessage("Poll started. Follow the results in chat.");
          } catch (e) {
            setMessage(messageOf(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Poll question
            <input required maxLength={120} name="question" />
          </label>
          <label>
            Choices (2–5, one per line)
            <textarea name="choices" rows={5} required />
          </label>
          <div className="field-row">
            <label>
              Duration in seconds
              <input name="seconds" type="number" min={5} max={3600} defaultValue={60} required />
            </label>
            <label>
              Points per extra vote (0 disables)
              <input name="cost" type="number" min={0} max={2147483647} defaultValue={0} required />
            </label>
          </div>
          <button type="submit" className="btn fill">
            Start poll
          </button>
        </fieldset>
      </form>
      {message && <p>{message}</p>}
      <div className="desk-foot">
        <a href={`/chat.html?broadcast=${encodeURIComponent(channel)}.hang`}>Open channel chat</a>
        {owner && (
          <a href="/poll.html?setup=1" target="_blank" rel="noreferrer">
            Pair poll browser source
          </a>
        )}
      </div>
    </section>
  );
}

export function ChatPoll({
  channel,
  signedIn,
  revision,
}: {
  channel: string;
  signedIn: boolean;
  revision?: number;
}) {
  const [poll, setPoll] = useState<Poll | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const feed = useRef<ReturnType<typeof followPoll> | null>(null);
  useEffect(() => {
    const f = followPoll(channel, setPoll);
    feed.current = f;
    return f.stop;
  }, [channel]);
  useEffect(() => {
    if (revision) feed.current?.refresh();
  }, [revision]);
  if (!poll) return null;
  const closed = Date.now() >= Date.parse(poll.ends_at);
  const canVote = signedIn && !closed && (!poll.voted || poll.cost > 0);
  async function vote(p: Poll, i: number) {
    if (p.voted && !window.confirm(`Spend ${p.cost} channel points on ${p.choices[i]}?`)) return;
    setBusy(true);
    setError("");
    try {
      await castVote(channel, p, i);
      setPoll((current) => (current?.id === p.id ? { ...current, voted: true } : current));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      feed.current?.refresh();
      setBusy(false);
    }
  }
  return (
    <details className="chat-poll" key={poll.id} open={!closed}>
      <summary>
        {closed ? "Final results" : "Poll"} · {poll.question}
      </summary>
      {!closed && (
        <small>
          Closes at {new Date(poll.ends_at).toLocaleTimeString()} ·{" "}
          {!signedIn
            ? "Sign in to vote"
            : !poll.voted
              ? "One free vote"
              : poll.cost
                ? "Free vote used"
                : "You voted"}
        </small>
      )}
      {poll.choices.map((choice, i) => (
        <div key={choice}>
          <span>
            {choice} · {poll.votes[i]}
          </span>
          {canVote && (
            <button
              className="btn"
              type="button"
              aria-label={
                poll.voted ? `Spend ${poll.cost} points on ${choice}` : `Vote for ${choice}`
              }
              disabled={busy}
              onClick={() => void vote(poll, i)}
            >
              {poll.voted ? `Spend ${poll.cost} points` : "Vote"}
            </button>
          )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
