import { api } from "./account-api.ts";
import { startEventSource } from "./event-source.ts";
import { overlayShell } from "./overlay-shell.ts";
import "./styles/goals.css";

export interface Settings {
  kind: string;
  label: string;
  current: number;
  target: number;
  followers: number;
  items: string[];
}

function render(view: HTMLElement, data: Settings) {
  const meter = view.querySelector("section") ?? document.createElement("section");
  if (data.kind) {
    const value = data.kind === "followers" ? data.followers : data.current;
    meter.textContent = `${data.label} · ${value} / ${data.target}`;
    const progress = document.createElement("progress");
    progress.max = data.target;
    progress.value = value;
    progress.setAttribute("aria-label", data.label);
    meter.append(progress);
    if (!meter.isConnected) view.prepend(meter);
  } else meter.remove();
  const ticker = view.querySelector("aside") ?? document.createElement("aside");
  const text = data.items.join("   •   ");
  if (!text) ticker.remove();
  else if (ticker.textContent !== text) {
    const line = document.createElement("span");
    line.textContent = text;
    ticker.replaceChildren(line);
    view.append(ticker);
    line.animate(
      [{ transform: `translateX(${view.clientWidth}px)` }, { transform: "translateX(-100%)" }],
      { duration: (view.clientWidth + line.offsetWidth) * 12, iterations: Infinity },
    );
  }
}

const { root, demo, fail } = overlayShell();
root.classList.add("goals");
if (demo)
  render(root, {
    kind: "followers",
    label: "Followers",
    followers: 72,
    current: 0,
    target: 100,
    items: ["Welcome to the stream", "Next show on Friday"],
  });
else {
  let refresh = () => {};
  void startEventSource(
    root,
    (event) => {
      if (event.type === "follow") refresh();
    },
    fail,
    (channel) => {
      const view = document.createElement("div");
      root.replaceChildren(view);
      let latest = 0;
      const timer = setInterval(() => {
        if (view.isConnected) refresh();
        else clearInterval(timer);
      }, 10000);
      refresh = () => {
        const request = ++latest;
        void api<Settings>(
          "GET",
          `/api/goals/${encodeURIComponent(channel.replace(/^events:/, ""))}`,
        ).then(
          (data) => {
            if (request === latest) render(view, data);
          },
          () => {
            if (request === latest) view.replaceChildren();
          },
        );
      };
      refresh();
    },
  );
}
