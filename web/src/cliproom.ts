import { selectionSource } from "./selection-source.ts";

interface Selection {
  title: string;
  submitter: string;
}

selectionSource<Selection>(
  "/api/channel/cliproom/source",
  "cliproom.changed",
  (card, item) => {
    card.textContent = `Now showing · ${item.title || "Title unavailable"} · @${item.submitter}`;
  },
  (item) => !item.title,
);
