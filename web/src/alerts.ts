import { alertLimit, alertQueue } from "./alert-queue.ts";
import { startEventSource } from "./event-source.ts";
import { overlayShell } from "./overlay-shell.ts";
import "./styles/alerts.css";

const { root, demo, fail } = overlayShell();
const limit = alertLimit(new URLSearchParams(location.search).get("max"));
const receive = alertQueue(limit, (label, done) => {
  const row = document.createElement("div");
  row.textContent = label;
  root.append(row);
  if (!demo)
    setTimeout(() => {
      row.remove();
      done();
    }, 6000);
});
if (demo) {
  receive({ id: "one", at: 1, type: "follow", value: "River" });
  receive({ id: "two", at: 2, type: "clip" });
  receive({ id: "three", at: 3, type: "follow" });
} else {
  void startEventSource(root, receive, fail);
}
