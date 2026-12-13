// The open reports on the moderator console: who reported, what, the reason, the note and when.
// A report of a chat message also shows the message and when it was sent, and links to the channel.
import { useEffect, useState } from "react";
import {
  describeTarget,
  type OpenReport,
  openReports,
  reasonLabel,
  targetPage,
} from "../reports.ts";

export function ReportList() {
  const [reports, setReports] = useState<OpenReport[] | undefined>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    openReports(controller.signal)
      .then(setReports)
      .catch((failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, []);
  return (
    <section id="reports" aria-labelledby="reports-title">
      <h2 id="reports-title">Open reports</h2>
      {error && <p role="alert">{error}</p>}
      {reports?.length === 0 && <p className="quiet">No open reports</p>}
      <ul aria-label="Open reports">
        {reports?.map((report) => (
          <li key={report.id}>
            {new Date(report.created_at).toLocaleString()} {report.reporter} reported{" "}
            {describeTarget(report)}
            {report.chat?.sent_at && <> at {new Date(report.chat.sent_at).toLocaleString()}</>}
            {report.chat?.text && (
              <>
                {" "}
                <q className="report-message">{report.chat.text}</q>
              </>
            )}
            : {reasonLabel(report.reason)}
            {report.note && <q> {report.note}</q>}
            {targetPage(report) && (
              <>
                {" "}
                <a href={targetPage(report)}>{report.chat ? "Open channel" : "Open"}</a>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
