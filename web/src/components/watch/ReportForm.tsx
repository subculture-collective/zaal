// The report form: one of a short list of reasons and an optional note. It is shared by the
// "more" menu (ReportMenu.tsx) and the chat's report dialog (ChatReport.tsx).
import { type FormEvent, useId, useState } from "react";
import { MAX_NOTE, REPORT_REASONS, type ReportTarget, sendReport } from "../../reports.ts";

interface Props {
  target: ReportTarget;
  /** What the form says is being reported, such as "alice" or "the broadcast of 1 Jan". */
  subject: string;
  onSent: () => void;
  onCancel: () => void;
  /** Passed to the form element. */
  role?: "dialog";
  className?: string;
}

export function ReportForm({ target, subject, onSent, onCancel, role, className }: Props) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await sendReport(target, reason, note);
      onSent();
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  };

  return (
    <form
      role={role}
      aria-label={`Report ${subject}`}
      className={className}
      onSubmit={(event) => void submit(event)}
    >
      <p>Report {subject}</p>
      <label htmlFor={`${id}-reason`}>Reason</label>
      <select
        id={`${id}-reason`}
        required
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      >
        <option value="" disabled>
          Choose a reason
        </option>
        {REPORT_REASONS.map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-note`}>Note (optional)</label>
      <textarea
        id={`${id}-note`}
        maxLength={MAX_NOTE}
        rows={3}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      {error && <p role="alert">{error}</p>}
      <div className="report-buttons">
        <button type="submit" className="btn fill" disabled={busy || !reason}>
          Send report
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
