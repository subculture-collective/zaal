import { createRoot } from "react-dom/client";
import { Predictions } from "./components/Predictions.tsx";
import { overlayShell } from "./overlay-shell.ts";

const { root, fail } = overlayShell();
const channel = new URLSearchParams(location.search).get("channel");
if (channel) createRoot(root).render(<Predictions channel={channel} mode="source" />);
else fail("Copy the prediction source URL from the producer desk.");
