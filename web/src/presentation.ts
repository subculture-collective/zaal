import { startEventSource } from "./event-source.ts";
import { overlayShell } from "./overlay-shell.ts";
import { type Presentation, screens } from "./presentation-state.ts";
import "./styles/presentation.css";

const { root, demo, fail } = overlayShell();
let timer: number | undefined;
function render(state: Presentation) {
  window.clearInterval(timer);
  root.replaceChildren();
  if (!state.screen) return;
  const panel = document.createElement("section");
  function line(tag: string, value?: string) {
    const element = document.createElement(tag);
    if (value) {
      element.textContent = value;
      panel.append(element);
    }
    return element;
  }
  line("p", screens[state.screen]);
  line("h1", state.title);
  if (state.until) {
    const end = Date.parse(state.until);
    const clock = line("time", "00:00");
    function tick() {
      const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      clock.textContent = [Math.floor(seconds / 60), seconds % 60]
        .map((n) => String(n).padStart(2, "0"))
        .join(":");
    }
    tick();
    timer = window.setInterval(tick, 1000);
  }
  line("p", state.next && `Up next · ${state.next}`);
  line("small", state.link);
  root.append(panel);
}

// Recover the current screen on load and after missed events, even while offline on air.
async function refresh() {
  const credential = localStorage.getItem("zaal.event-source");
  if (!credential || root.querySelector("form")) return;
  try {
    const response = await fetch("/api/channel/presentation/source", {
      credentials: "omit",
      headers: { Authorization: `Bearer ${credential}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (credential === localStorage.getItem("zaal.event-source") && !root.querySelector("form"))
      render(data);
  } catch {
    if (!root.querySelector("form")) render({});
  }
}
if (demo) {
  render({
    screen: "starting",
    title: "Evening session",
    next: "Live music",
    link: "https://example.com",
    until: new Date(Date.now() + 300000).toISOString(),
  });
} else {
  let stopped = false;
  await startEventSource(
    root,
    () => {},
    (message) => {
      stopped = true;
      fail(message);
    },
  );
  if (new URLSearchParams(location.search).get("setup") !== "1") {
    async function poll() {
      if (stopped) return;
      await refresh();
      window.setTimeout(poll, 3000);
    }
    void poll();
  }
}
