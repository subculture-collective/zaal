// Reporting from the chat: a message from its row or from a user's card, or a user from their
// card. A modal dialog like the card, held by the panel so that the row it came from may leave
// the DOM. The form and the reasons are the ones of every other report (watch/ReportForm.tsx).
// What the report carries is in web/chat/report.ts. Chat expires, so the report carries what the viewer saw: the text, the sender and the time.
import { useCallback, useEffect, useRef, useState } from "react";
import { type ChatReportTarget, reportFor } from "../../chat/report.ts";
import "../styles/report.css";
import { ReportForm } from "./watch/ReportForm.tsx";

interface Props {
  target: ChatReportTarget;
  channel: string;
  /** The signed-in account's name; null for a guest, who is asked to sign in. */
  viewer: string | null;
  close: () => void;
}

export function ChatReport({ target, channel, viewer, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sent, setSent] = useState(false);
  // Closed as Escape closes it, so the browser gives the focus back; the dialog goes on its close
  // event.
  const shut = () => dialog.current?.close();
  const subject = target.kind === "message" ? `what ${target.line.user} said` : target.name;

  // Opens as a modal, and gives the focus back to what had it.
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (element && !element.open) element.showModal();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog ref={dialog} className="chat-report" aria-label={`Report ${subject}`} onClose={close}>
      {viewer === null ? (
        <>
          <p>
            <a href="/account.html">Sign in</a> to report {subject}.
          </p>
          <button type="button" className="btn" onClick={shut}>
            Close
          </button>
        </>
      ) : sent ? (
        <>
          <p role="status">Thanks for letting us know.</p>
          <button type="button" className="btn" onClick={shut}>
            Close
          </button>
        </>
      ) : (
        <>
          {target.kind === "message" && <blockquote>{target.line.text}</blockquote>}
          <ReportForm
            target={reportFor(channel, target)}
            subject={subject}
            onSent={() => setSent(true)}
            onCancel={shut}
          />
        </>
      )}
    </dialog>
  );
}

/** Which report is open, and a way to open one. `open` is stable, for the memoized rows. */
export function useReport(
  channel: string,
  viewer: string | null,
): { open: (target: ChatReportTarget) => void; dialog: React.ReactNode } {
  const [target, setTarget] = useState<ChatReportTarget | null>(null);
  const open = useCallback((next: ChatReportTarget) => setTarget(next), []);
  const close = useCallback(() => setTarget(null), []);
  return {
    open,
    dialog: target && (
      <ChatReport target={target} channel={channel} viewer={viewer} close={close} />
    ),
  };
}
