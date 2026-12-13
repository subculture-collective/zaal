// Zaal site: theme picker. The page reads fully without this file.
(() => {
  const root = document.documentElement;
  const marks = { light: "mark-primary", dark: "mark-dark", violet: "mark-violet" };
  const prefix = document.querySelector("[data-mark]")?.getAttribute("src").replace(/mark-[a-z]+\.svg$/, "") ?? "";
  const store = {
    get() { try { return localStorage.getItem("zaal-theme"); } catch { return null; } },
    set(v) { try { v === "system" ? localStorage.removeItem("zaal-theme") : localStorage.setItem("zaal-theme", v); } catch {} },
  };
  const dark = matchMedia("(prefers-color-scheme: dark)");
  function apply(choice) {
    if (choice === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", choice);
    const shown = choice === "system" ? (dark.matches ? "dark" : "light") : choice;
    document.querySelectorAll("[data-mark]").forEach((img) => { img.src = `${prefix}${marks[shown]}.svg`; });
    document.querySelectorAll("[data-theme-choice]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.themeChoice === choice)));
  }
  let choice = store.get() || "system";
  apply(choice);
  dark.addEventListener("change", () => apply(choice));
  const picker = document.querySelector("[data-themes]");
  if (picker) {
    picker.classList.add("ready");
    picker.addEventListener("click", (e) => {
      const b = e.target.closest("[data-theme-choice]");
      if (!b) return;
      choice = b.dataset.themeChoice;
      store.set(choice);
      apply(choice);
    });
  }
})();
