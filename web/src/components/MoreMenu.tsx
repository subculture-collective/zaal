// The bar's More menu (#381): About Zaal, Docs, Source and Support, and the theme choice. On a
// phone it also lists Following and Browse, which the bar has no room for. The arrows move,
// Escape closes it and returns to the button.

import { useEffect } from "react";
import type { ThemeChoice } from "../theme.ts";
import { type BarLink, menuTarget, moreLinks } from "../topbar.ts";
import { useMenu } from "./useMenu.ts";

export const themeLabels: Record<ThemeChoice, string> = {
  system: "Auto",
  light: "Light",
  dark: "Dark",
  violet: "Violet",
};

/** The menu's items that can take focus now; the phone-only links are hidden on a wide screen. */
function itemsOf(root: HTMLElement | null): HTMLElement[] {
  const all = root?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [];
  return Array.from(all).filter((item) => item.getClientRects().length > 0);
}

export function MoreMenu({
  pages,
  choices,
  choice,
  onPick,
}: {
  pages: BarLink[];
  choices: ThemeChoice[];
  choice: ThemeChoice;
  onPick: (next: ThemeChoice) => void;
}) {
  const menu = useMenu();
  const { open, root } = menu;
  // Opening moves focus to the first item, so the arrows work at once.
  useEffect(() => {
    if (open) itemsOf(root.current)[0]?.focus();
  }, [open, root]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Tab") {
      menu.setOpen(false);
      return;
    }
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        menu.setOpen(true);
      }
      return;
    }
    const items = itemsOf(root.current);
    const next = menuTarget(
      event.key,
      items.indexOf(document.activeElement as HTMLElement),
      items.length,
    );
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    // The handler only routes keys already pressed on the button or an item inside.
    // biome-ignore lint/a11y/noStaticElementInteractions: a menu's keyboard handling.
    <div className="shell-more" ref={root} onKeyDown={onKeyDown}>
      <button
        ref={menu.button}
        type="button"
        className="shell-more-button"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="shell-more"
        onClick={() => menu.setOpen(!open)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" width="20" height="20">
          <path
            fill="currentColor"
            d="M12 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"
          />
        </svg>
      </button>
      {open && (
        <div id="shell-more" className="more-menu" role="menu" aria-label="More">
          <div className="more-pages">
            {pages.map((link) => (
              <a
                key={link.label}
                role="menuitem"
                href={link.href}
                aria-current={link.current ? "page" : undefined}
              >
                {link.label}
              </a>
            ))}
          </div>
          <hr className="more-rule more-rule-pages" />
          <div>
            {moreLinks.map((link) => (
              <a key={link.label} role="menuitem" href={link.href}>
                {link.label}
              </a>
            ))}
          </div>
          <hr className="more-rule" />
          <fieldset className="more-themes">
            <legend className="more-heading">Theme</legend>
            {choices.map((option) => (
              <button
                key={option}
                type="button"
                role="menuitemradio"
                aria-checked={option === choice}
                onClick={() => onPick(option)}
              >
                {themeLabels[option]}
              </button>
            ))}
          </fieldset>
        </div>
      )}
    </div>
  );
}
