import { startEventSource } from "./event-source.ts";
import { overlayShell } from "./overlay-shell.ts";
import { followPoll, type Poll } from "./polls.ts";
import "./styles/goals.css";

const { root, demo, fail } = overlayShell();
root.classList.add("goals");

function card(poll: Pick<Poll, "question" | "choices" | "votes" | "ends_at">) {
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
  return card;
}
let feed: ReturnType<typeof followPoll> | undefined;
if (demo) {
  root.append(
    card({
      question: "What should we play next?",
      choices: ["Jazz", "Rock"],
      votes: [7, 4],
      ends_at: new Date(Date.now() + 60000).toISOString(),
    }),
  );
} else {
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
        if (poll) view.append(card(poll));
      });
    },
  );
}
