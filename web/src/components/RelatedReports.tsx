import { useState } from "react";
import { api, messageOf } from "../account-api.ts";

type Report = { title: string; url: string };

function safe(report: Report) {
  if (!URL.canParse(report.url)) return false;
  const url = new URL(report.url);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
}

export function RelatedReports({ path }: { path: string }) {
  const [reports, setReports] = useState<Report[]>();
  const [busy, setBusy] = useState(false);
  const [error, show] = useState("");
  async function search() {
    setBusy(true);
    show("");
    try {
      setReports((await api<Report[]>("POST", path)).filter(safe));
    } catch (error) {
      show(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Related reports">
      <h4>Related reports</h4>
      {reports ? (
        reports.length ? (
          <ul>
            {reports.map(({ title, url }) => (
              <li key={url}>
                <a href={url} target="_blank" rel="noopener noreferrer">
                  {title} · {new URL(url).hostname}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p>No other reports found.</p>
        )
      ) : (
        <>
          <p className="quiet">
            Search sends words from the original headline to SearXNG and its news providers.
          </p>
          <button type="button" className="btn" disabled={busy} onClick={() => void search()}>
            {busy ? "Searching…" : "Find related reports"}
          </button>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}
