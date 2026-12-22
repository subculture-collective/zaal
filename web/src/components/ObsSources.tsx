import { useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { CopyField } from "./CopyField.tsx";

interface Source {
  name: string;
  about: string;
  /** Page and query of the address to add in OBS. */
  page: string;
  /** Whether it needs the pairing code; the others are public. */
  paired: boolean;
}

function sources(channel: string): Source[] {
  const name = encodeURIComponent(channel);
  return [
    {
      name: "Alerts",
      about: "Follows, raids, rewards, clips, poll results and goals as they happen.",
      page: "alerts.html",
      paired: true,
    },
    {
      name: "Chat",
      about: "Your chat on a clear background.",
      page: `overlay.html?broadcast=${name}.hang`,
      paired: false,
    },
    { name: "Goals", about: "Your goal meter and ticker.", page: "goals.html", paired: true },
    {
      name: "Poll",
      about: "The poll that is open, and its result.",
      page: "poll.html",
      paired: true,
    },
    {
      name: "Prediction",
      about: "The open prediction and its pools.",
      page: `prediction.html?channel=${name}`,
      paired: false,
    },
    {
      name: "Presentation",
      about: "Your starting, break and ending screens.",
      page: "presentation.html",
      paired: true,
    },
    {
      name: "Link deck",
      about: "What is playing from the deck. Add ?next=1 to show the next approved title.",
      page: "deck-overlay.html",
      paired: true,
    },
    {
      name: "Clip room",
      about: "The title and sender of the clip you are showing.",
      page: "cliproom.html",
      paired: true,
    },
  ];
}

/** Every browser source a streamer can add in OBS, with the code that pairs them. */
export function ObsSources({ channel }: { channel: string }) {
  return (
    <section aria-labelledby="obs-sources">
      <h2 id="obs-sources">OBS sources</h2>
      <p className="quiet">Add each address in OBS as a browser source.</p>
      <Pairing />
      <ul>
        {sources(channel).map((source) => (
          <SourceRow key={source.name} source={source} />
        ))}
      </ul>
    </section>
  );
}

function SourceRow({ source }: { source: Source }) {
  const [preview, setPreview] = useState(false);
  const url = new URL(`/${source.page}`, location.origin);
  const demo = new URL(url);
  demo.searchParams.set("demo", "1");
  return (
    <li>
      <h3>{source.name}</h3>
      <p>
        {source.about} {source.paired ? "Needs pairing." : "No pairing needed."}
      </p>
      <CopyField label={`${source.name} address`} value={url.href} />
      <button
        type="button"
        className="btn"
        aria-expanded={preview}
        aria-label={`${preview ? "Hide" : "Preview"} ${source.name}`}
        onClick={() => setPreview(!preview)}
      >
        {preview ? "Hide preview" : "Preview"}
      </button>
      {preview && <iframe title={`${source.name} preview`} src={demo.pathname + demo.search} />}
    </li>
  );
}

function Pairing() {
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function pair(replace: boolean) {
    if (replace && !confirm("Sign out every paired OBS source?")) return;
    setBusy(true);
    setCode("");
    setMessage("");
    try {
      if (replace) await api("DELETE", "/api/channel/events/pair");
      const next = await api<{ code: string }>("POST", "/api/channel/events/pair");
      setCode(next.code);
      setMessage(
        replace
          ? "Old pairing ended. Pair one source with this code, then refresh the others."
          : "The code works once, within five minutes.",
      );
    } catch (error) {
      setMessage(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p>
        In OBS, right-click a source, choose Interact and paste a pairing code, off air. Your other
        sources share that pairing: refresh them.
      </p>
      {code && <CopyField label="Pairing code" value={code} secret />}
      <div className="desk-foot">
        <button type="button" className="btn" disabled={busy} onClick={() => void pair(false)}>
          Get pairing code
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void pair(true)}>
          Replace pairing
        </button>
      </div>
      <p role="status">{message}</p>
    </>
  );
}
