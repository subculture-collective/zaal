import type { ChannelEvent } from "./channel-events.ts";
import { startEventSource } from "./event-source.ts";
import { overlayShell } from "./overlay-shell.ts";
import "./styles/goals.css";

// Read the paired channel on initial grant, each change and every reconnect.
// Periodic reads cover missed events and titles that arrive asynchronously.
export function selectionSource<T>(
  path: string,
  changed: ChannelEvent["type"],
  render: (card: HTMLElement, item: T) => void,
  { retrySoon, sample }: { retrySoon?: (item: T) => boolean; sample: T },
) {
  const { root, demo, fail } = overlayShell();
  root.classList.add("goals");
  let refresh = () => {};
  if (demo) {
    const card = document.createElement("section");
    render(card, sample);
    root.append(card);
    return;
  }

  void startEventSource(
    root,
    (event) => {
      if (event.type === changed) refresh();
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
        let item: T | null = null;
        try {
          const response = await fetch(path, {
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
          render(card, item);
          view.append(card);
        }
        timer = window.setTimeout(refresh, item && retrySoon?.(item) ? 500 : 5000);
      };
      refresh();
    },
    () => refresh(),
  );
}
