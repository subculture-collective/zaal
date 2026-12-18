import { useState } from "react";
import { api, messageOf } from "../account-api.ts";

export interface Question {
  id: string;
  text: string;
  submitter: string;
  status: "pending" | "approved";
  showing: boolean;
}

export function Questions({
  channel,
  questions,
  triage = false,
  canShow,
  refresh,
}: {
  channel: string;
  questions: Question[];
  triage?: boolean;
  canShow: boolean;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, show] = useState("");
  async function change(id: string, action: string) {
    if (busy) return;
    setBusy(true);
    show("");
    try {
      await api("PUT", `/api/channels/${encodeURIComponent(channel)}/deck/questions/${id}`, {
        action,
      });
    } catch (err) {
      show(messageOf(err));
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  return (
    <>
      <h3>Viewer questions</h3>
      {triage && (
        <p>
          Approve a question to send it to the producer desk. It stays off screen until someone
          chooses Show on overlay.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {!questions.length && <p>{triage ? "No open questions." : "No approved questions."}</p>}
      <ul aria-label="Viewer questions">
        {questions.map((q) => (
          <li key={q.id} aria-current={q.showing}>
            <strong>
              {q.showing ? "On screen" : q.status === "pending" ? "Pending" : "Approved"}
            </strong>{" "}
            · {q.submitter}
            <p style={{ overflowWrap: "anywhere" }}>
              <bdi>{q.text}</bdi>
            </p>
            <div className="deck-actions">
              {q.status === "pending" && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void change(q.id, "approve")}
                >
                  Approve question
                </button>
              )}
              {canShow && q.status === "approved" && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void change(q.id, q.showing ? "hide" : "show")}
                >
                  {q.showing ? "Hide from overlay" : "Show on overlay"}
                </button>
              )}
              {(canShow || !q.showing) && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void change(q.id, "answered")}
                >
                  Mark answered
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
