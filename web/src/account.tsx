// account.html: mounts the account page.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Account } from "./components/Account.tsx";
import { QuickAdd } from "./components/QuickAdd.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("page has no #root element");

let page = <Account />;
if (location.search === "?quick-add") {
  const fragment = location.hash.slice(1);
  history.replaceState(null, "", location.pathname + location.search);
  let url = "";
  try {
    url = decodeURIComponent(fragment);
  } catch {
    // A malformed bookmark still lets the owner paste a link.
  }
  page = window.top === window ? <QuickAdd url={url} /> : <p>Open quick add in its own tab.</p>;
}

createRoot(root).render(<StrictMode>{page}</StrictMode>);
