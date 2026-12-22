import { createRoot } from "react-dom/client";
import { Predictions } from "./components/Predictions.tsx";
import { overlayShell } from "./overlay-shell.ts";

const { root, demo, fail } = overlayShell();
const channel = new URLSearchParams(location.search).get("channel");
if (demo)
  createRoot(root).render(
    <section className="prediction">
      <strong>Will we beat the boss tonight?</strong>
      <p>Pool of 300 points · 45s left</p>
      <ol>
        <li>Yes · 200 pts · 1.50×</li>
        <li>No · 100 pts · 3.00×</li>
      </ol>
    </section>,
  );
else if (channel) createRoot(root).render(<Predictions channel={channel} mode="source" />);
else fail("Copy the prediction source URL from the producer desk.");
