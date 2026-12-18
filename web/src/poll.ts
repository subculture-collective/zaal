import { startEventSource } from "./event-source.ts";
import { overlayShell } from "./overlay-shell.ts";
import { followPoll } from "./polls.ts";
import "./styles/goals.css";

const { root, fail } = overlayShell();
root.classList.add("goals");
let feed: ReturnType<typeof followPoll> | undefined;
void startEventSource(
  root,
  (event) => {
    if (event.type === "poll") feed?.refresh();
  },
  fail,
  (channel) => {
    feed?.stop();
    const view = document.createElement("div");
    root.replaceChildren(view);
    feed = followPoll(channel.replace(/^events:/, ""), (poll) => {
      if (!view.isConnected) {
        feed?.stop();
        return;
      }
      view.replaceChildren();
      if (!poll) return;
      const card = document.createElement("section");
      const closed = Date.now() >= Date.parse(poll.ends_at);
      card.textContent = `${closed ? "Final results" : "Poll"} · ${poll.question}`;
      const total = poll.votes.reduce((sum, n) => sum + n, 0);
      for (const [i, choice] of poll.choices.entries()) {
        const row = document.createElement("div");
        row.textContent = `${choice} · ${poll.votes[i]}`;
        const bar = document.createElement("progress");
        bar.max = Math.max(1, total);
        bar.value = poll.votes[i];
        bar.setAttribute("aria-label", choice);
        card.append(row, bar);
      }
      view.append(card);
    });
  },
);
