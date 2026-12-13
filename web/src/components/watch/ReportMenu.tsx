// A small "more" menu with a Report action, for a channel, a past broadcast or a clip (#265, #259). Signed-out
// viewers are asked to sign in. The form takes one of a short list of reasons and an optional
// note; the confirmation thanks the viewer and says nothing about what happens to the report.
import { useState } from "react";
import { signedIn } from "../../clips.ts";
import type { ReportTarget } from "../../reports.ts";
import "../../styles/report.css";
import { ReportForm } from "./ReportForm.tsx";

type Step = "closed" | "menu" | "sign-in" | "form" | "sent";

interface Props {
  target: ReportTarget;
  /** What the form says is being reported, such as "alice" or "the broadcast of 1 Jan". */
  subject: string;
}

export function ReportMenu({ target, subject }: Props) {
  const [step, setStep] = useState<Step>("closed");

  const close = () => setStep("closed");

  const begin = async () => {
    setStep((await signedIn()) ? "form" : "sign-in");
  };

  return (
    <div className="report-menu">
      <button
        type="button"
        className="btn report-more"
        aria-label={`More about ${subject}`}
        aria-haspopup="menu"
        aria-expanded={step === "menu"}
        onClick={() => setStep(step === "closed" ? "menu" : "closed")}
      >
        ⋯
      </button>
      {step === "menu" && (
        <div role="menu" className="report-pop">
          <button type="button" role="menuitem" onClick={() => void begin()}>
            Report
          </button>
        </div>
      )}
      {step === "sign-in" && (
        <div role="dialog" aria-label="Report" className="report-pop">
          <p>
            <a href="/account.html">Sign in</a> to report {subject}.
          </p>
          <button type="button" onClick={close}>
            Close
          </button>
        </div>
      )}
      {step === "form" && (
        <ReportForm
          role="dialog"
          className="report-pop"
          target={target}
          subject={subject}
          onSent={() => setStep("sent")}
          onCancel={close}
        />
      )}
      {step === "sent" && (
        <div role="dialog" aria-label="Report" className="report-pop">
          <p role="status">Thanks for letting us know.</p>
          <button type="button" onClick={close}>
            Close
          </button>
        </div>
      )}
    </div>
  );
}
