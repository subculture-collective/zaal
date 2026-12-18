// desk.html: mounts the producer desk.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ProducerDesk } from "./components/ProducerDesk.tsx";
import { SharedShelf } from "./components/Shelves.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("page has no #root element");

createRoot(root).render(
  <StrictMode>
    {new URLSearchParams(location.search).has("shelf") ? <SharedShelf /> : <ProducerDesk />}
  </StrictMode>,
);
