import { alertCard, playAlert } from "./alert-card.ts";
import { alertLimit, alertQueue } from "./alert-queue.ts";
import { type AlertSettings, defaultAlerts } from "./alert-settings.ts";
import { startEventSource } from "./event-source.ts";
import { overlayShell } from "./overlay-shell.ts";
import { pollResults } from "./poll-results.ts";
import "./styles/alerts.css";

const { root, demo, fail } = overlayShell();
const params = new URLSearchParams(location.search);
const limit = alertLimit(params.get("max"));
const preview = params.get("preview") === "1";
let settings: AlertSettings = defaultAlerts;
const receive = alertQueue(
  limit,
  (label, done, _seconds, look) => {
    // The demo page keeps its alerts, silent.
    if (demo) root.append(alertCard(label, look));
    else playAlert(root, label, look, done);
  },
  () => settings,
);
if (preview) {
  // The desk's editor calls this on its own page, framed (components/AlertPreview.tsx).
  let stop = () => {};
  window.zaalAlertPreview = (label, look, play) => {
    stop();
    const still = () => root.replaceChildren(alertCard(label, look));
    if (!play) return still();
    root.replaceChildren();
    stop = playAlert(root, label, look, still);
  };
} else if (demo) {
  receive({ id: "one", at: 1, type: "follow", value: "River" });
  receive({ id: "two", at: 2, type: "clip" });
  receive({ id: "three", at: 3, type: "follow" });
} else {
  // Events wait here for the settings in force when they arrived, and keep their order.
  let loaded = Promise.resolve();
  let reload = () => {};
  const polls = pollResults(receive);
  void startEventSource(
    root,
    (event) => {
      if (event.type === "alerts.changed") reload();
      else if (event.type === "poll") polls.refresh();
      else void loaded.then(() => receive(event));
    },
    fail,
    (channel, credential) => {
      reload = () => {
        loaded = loaded.then(async () => {
          try {
            const response = await fetch("/api/channel/alerts/source", {
              credentials: "omit",
              headers: { Authorization: `Bearer ${credential()}` },
              signal: AbortSignal.timeout(5000),
            });
            if (!response.ok) return;
            settings = (await response.json()).alerts;
          } catch {
            // Keep what we have: an alert with old settings beats none.
          }
          polls.watch(settings.poll.enabled ? channel.replace(/^events:/, "") : "");
        });
      };
      reload();
    },
    // Read again after a reconnect, in case a change was missed.
    () => reload(),
  );
}
