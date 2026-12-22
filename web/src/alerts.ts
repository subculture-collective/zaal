import { alertLimit, alertQueue } from "./alert-queue.ts";
import { type AlertSettings, defaultAlerts } from "./alert-settings.ts";
import { startEventSource } from "./event-source.ts";
import { overlayShell } from "./overlay-shell.ts";
import { pollResults } from "./poll-results.ts";
import "./styles/alerts.css";

const { root, demo, fail } = overlayShell();
const limit = alertLimit(new URLSearchParams(location.search).get("max"));
let settings: AlertSettings = defaultAlerts;
const receive = alertQueue(
  limit,
  (label, done, seconds, setting) => {
    const row = document.createElement("div");
    if (setting.image_url) {
      const image = document.createElement("img");
      image.alt = "";
      // A file removed since the settings were read leaves the words.
      image.onerror = () => image.remove();
      image.src = setting.image_url;
      row.append(image);
    }
    row.append(label);
    root.append(row);
    if (demo) return;
    const sound = setting.sound_url ? new Audio(setting.sound_url) : undefined;
    if (sound) {
      sound.volume = (setting.volume ?? 100) / 100;
      // OBS plays without being asked. A browser tab may refuse until it has been clicked.
      sound.play().catch(() => {});
    }
    setTimeout(() => {
      sound?.pause();
      row.remove();
      done();
    }, seconds * 1000);
  },
  () => settings,
);
if (demo) {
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
