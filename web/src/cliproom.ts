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
  { retrySoon: (item) => !item.title, sample: { title: "A great catch", submitter: "river" } },
);
