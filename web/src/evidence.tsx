// No account shell, chat, link previews or automatic token exchange on this page.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles/zaal.css";
import "./styles/moderate.css";

type Evidence = {
  channel: string;
  name: string;
  expires: string;
  messages: { at: string; text: string }[];
  categories: string[];
};

let token: string;

function EvidencePage() {
  const [data, setData] = useState<Evidence>();
  const [status, show] = useState(token ? "" : "Open the original private link.");
  async function open() {
    show("Loading…");
    try {
      const body = JSON.stringify({ token });
      token = "";
      const res = await fetch("/api/safety/read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      if (!res.ok) throw new Error();
      setData(await res.json());
      show("");
    } catch {
      show("This link is unavailable. It may have expired or been revoked.");
    }
  }
  return (
    <main className="console evidence">
      <div>
        <h1>Private watch log</h1>
        <p>Read only. Keep this information private.</p>
        {token && (
          <button type="button" onClick={open}>
            View evidence
          </button>
        )}
        <p role="status">{status}</p>
        {data && (
          <>
            <h2>
              {data.name} in {data.channel}
            </h2>
            <p>Link expires {new Date(data.expires).toLocaleString()}.</p>
            {data.categories.length > 0 && <p>Flag categories · {data.categories.join(", ")}</p>}
            <ul>
              {data.messages.map((m) => (
                <li key={m.at + m.text}>
                  <time dateTime={m.at}>{new Date(m.at).toLocaleString()}</time>
                  <p>{m.text}</p>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("page has no #root element");
const page = createRoot(root);
let version = 0;
function openLink() {
  // Another link pasted into this tab can be a same-document navigation.
  token = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  page.render(<EvidencePage key={++version} />);
}
window.addEventListener("hashchange", openLink);
openLink();
