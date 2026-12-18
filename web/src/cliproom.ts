import { startEventSource } from "./event-source.ts";
import { overlayShell } from "./overlay-shell.ts";
import "./styles/goals.css";

interface Selection {
  title: string;
  submitter: string;
}

const { root, fail } = overlayShell();
root.classList.add("goals");
let refresh = () => {};

void startEventSource(
  root,
  (event) => {
    if (event.type === "cliproom.changed") refresh();
  },
  fail,
  (_, credential) => {
    const view = document.createElement("div");
    root.replaceChildren(view);
    let timer: number;
    let latest = 0;
    refresh = async () => {
      window.clearTimeout(timer);
      if (!view.isConnected) return;
      const request = ++latest;
      let item: Selection | null = null;
      try {
        const response = await fetch("/api/channel/cliproom/source", {
          credentials: "omit",
          headers: { Authorization: `Bearer ${credential()}` },
          signal: AbortSignal.timeout(5000),
        });
        if (response.ok) item = await response.json();
      } catch {
        // Hide a stale selection until we can read the channel again.
      }
      if (request !== latest || !view.isConnected) return;
      view.replaceChildren();
      if (item) {
        const card = document.createElement("section");
        card.textContent = `Now showing · ${item.title || "Title unavailable"} · @${item.submitter}`;
        view.append(card);
      }
      // Recover missed changes and titles fetched asynchronously by the desk.
      timer = window.setTimeout(refresh, item && !item.title ? 500 : 5000);
    };
    refresh();
  },
  () => refresh(),
);
