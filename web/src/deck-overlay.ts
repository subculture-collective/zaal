import { selectionSource } from "./selection-source.ts";
import "./styles/deck-overlay.css";

interface NowPlaying {
  title?: string;
  question?: string;
  trigger_warning?: string;
  up_next?: string;
}

const next = new URLSearchParams(location.search).get("next") === "1";
const path = "/api/channel/deck/source" + (next ? "?next=1" : "");

const sample = { title: "A song for the evening", up_next: "A listener question" };
function render(card: HTMLElement, item: NowPlaying) {
  if (item.trigger_warning) {
    const bar = document.createElement("div");
    bar.className = "deck-warning";
    bar.textContent = `Trigger warning · ${item.trigger_warning}`;
    card.append(bar);
  }
  if (item.question) {
    const question = document.createElement("div");
    question.textContent = `Question · ${item.question}`;
    card.append(question);
  }
  if (item.title === undefined) return;
  const title = document.createElement("div");
  title.textContent = `Now playing · ${item.title || "Title unavailable"}`;
  card.append(title);
  if (next && item.up_next) {
    const upcoming = document.createElement("small");
    upcoming.textContent = `Up next · ${item.up_next}`;
    card.append(upcoming);
  }
}
selectionSource<NowPlaying>(path, "deck.changed", render, { sample });
