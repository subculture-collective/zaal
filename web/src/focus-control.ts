// Focuses the control that carries some words on screen, once it is there: a section's panel
// loads after it opens.

const named = "label, legend, h2, h3, summary";

function find(root: ParentNode, words: string): HTMLElement | null {
  for (const element of root.querySelectorAll<HTMLElement>(named)) {
    if (!element.textContent?.trim().startsWith(words)) continue;
    if (element instanceof HTMLLabelElement) return element.control;
    if (element instanceof HTMLLegendElement)
      // An upload's file input is hidden, and a button stands in for it.
      return (
        element.parentElement?.querySelector("input:not([hidden]), select, textarea, button") ??
        null
      );
    // A heading is not in the tab order; this lets it take the focus once.
    if (element.tagName !== "SUMMARY") element.tabIndex = -1;
    return element;
  }
  const buttons = [...root.querySelectorAll("button")];
  return buttons.find((button) => button.textContent.trim().startsWith(words)) ?? null;
}

let stop = () => {};

/**
 * Waits for the first of `words` under `root` and focuses it. The later ones are stand-ins for a
 * control that is not on screen, taken after a short wait. Any key or press gives up: the person
 * has moved on.
 */
export function focusControl(root: () => ParentNode | null, words: readonly string[]) {
  stop();
  if (!words.length) return;
  const started = Date.now();
  const timer = setInterval(() => {
    const waited = Date.now() - started;
    const scope = root();
    for (const text of waited < 1500 ? words.slice(0, 1) : words) {
      const element = scope && find(scope, text);
      if (!element) continue;
      for (
        let at = element.closest("details");
        at;
        at = at.parentElement?.closest("details") ?? null
      )
        if (element.tagName !== "SUMMARY") at.open = true;
      element.focus();
      // A hidden or disabled control does not take it yet.
      if (document.activeElement !== element) continue;
      element.scrollIntoView({ block: "center" });
      return stop();
    }
    if (waited > 10_000) stop();
  }, 100);
  const abort = () => stop();
  stop = () => {
    clearInterval(timer);
    removeEventListener("keydown", abort, true);
    removeEventListener("pointerdown", abort, true);
  };
  addEventListener("keydown", abort, true);
  addEventListener("pointerdown", abort, true);
}
