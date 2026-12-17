import "./styles/overlay-shell.css";

/** OBS sets the pixel dimensions. Each source fills that viewport without scrolling. */
export function overlayShell() {
  const root = document.getElementById("overlay");
  if (!root) throw new Error("page has no #overlay element");
  return {
    root,
    demo: new URLSearchParams(location.search).get("demo") === "1",
    fail(message: string) {
      root.classList.add("overlay-problem");
      root.setAttribute("role", "alert");
      root.textContent = message;
    },
  };
}
