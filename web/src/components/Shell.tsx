// The frame of every React page: the Zaal header, which stays at the top of the window (links,
// search, bell, account, and the More menu with the theme choice), the page, and the footer. Brand tokens and fonts come from styles/zaal.css (studio/brands/zaal).

import { type ReactNode, useEffect, useState } from "react";
import "../styles/zaal.css";
import {
  choose,
  onSystemChange,
  shownTheme,
  storedChoice,
  type Theme,
  type ThemeChoice,
  themeChanged,
  themeChoices,
} from "../theme.ts";
import { barLinks, type Section } from "../topbar.ts";
import { AccountMenu } from "./AccountMenu.tsx";
import { AuthDialog } from "./AuthDialog.tsx";
import { FollowNotice } from "./FollowNotice.tsx";
import { MoreMenu, themeLabels } from "./MoreMenu.tsx";
import markDark from "./marks/mark-dark.svg";
import markPrimary from "./marks/mark-primary.svg";
import markViolet from "./marks/mark-violet.svg";
import { NotificationBell } from "./NotificationBell.tsx";
import { SearchBox } from "./SearchBox.tsx";
import { SideBar } from "./SideBar.tsx";

const marks: Record<Theme, string> = { light: markPrimary, dark: markDark, violet: markViolet };

export function Shell({
  current,
  menuKey,
  go = (url) => location.assign(url),
  app = false,
  sidebar = false,
  children,
}: {
  current?: Section;
  menuKey?: string;
  go?: (url: string) => void;
  /** The page fills the window under the header, with no footer, as the watch page does. */
  app?: boolean;
  /** Home, Browse and the live channels on the left. Ignored with `app`, whose page has its own rail. */
  sidebar?: boolean;
  children: ReactNode;
}) {
  const [choice, setChoice] = useState<ThemeChoice>(storedChoice);
  const [, redraw] = useState(0);
  useEffect(() => onSystemChange(() => redraw((n) => n + 1)), []);
  useEffect(() => {
    const follow = () => setChoice(storedChoice());
    window.addEventListener(themeChanged, follow);
    return () => window.removeEventListener(themeChanged, follow);
  }, []);
  const pick = (next: ThemeChoice) => {
    choose(next);
    setChoice(next);
  };

  const [following, browse] = barLinks(current);
  const footer = !app && (
    <footer className="shell-footer">
      <a href="/docs/">Docs</a>
      <a href="https://github.com/subculture-collective/zaal">Source</a>
      <a href="https://subcult.tv/support">Support</a>
      <span>Zaal is free software under the GNU AGPL-3.0. A SUBCULT project.</span>
    </footer>
  );

  return (
    <>
      {/* biome-ignore lint/a11y/useValidAnchor: a skip link is in-page navigation; the handler only keeps the address. */}
      <a
        className="skip"
        href="#main"
        onClick={(event) => {
          // The fragment may name the open section (SectionLayout), so leave it alone.
          event.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="shell-bar">
        <a className="brand" href="/">
          <img src={marks[shownTheme(choice)]} alt="" width="36" height="36" />
          <span className="brand-name">ZAAL</span>
        </a>
        <nav className="shell-nav" aria-label="Main">
          {barLinks(current).map((link) => (
            <a key={link.label} href={link.href} aria-current={link.current ? "page" : undefined}>
              {link.label}
            </a>
          ))}
        </nav>
        <MoreMenu choices={themeChoices} choice={choice} onPick={pick} />
        <label className="phone-theme">
          <span aria-hidden="true">◐</span>
          <select
            aria-label="Theme"
            value={choice}
            onChange={(event) => pick(event.target.value as ThemeChoice)}
          >
            {themeChoices.map((option) => (
              <option key={option} value={option}>
                {themeLabels[option]}
              </option>
            ))}
          </select>
        </label>
        <SearchBox go={go} />
        <NotificationBell />
        <AccountMenu page={menuKey} />
      </header>
      <div className={sidebar && !app ? "shell-body" : "shell-pass"}>
        {sidebar && !app && (
          <SideBar current={current === "home" || current === "directory" ? current : undefined} />
        )}
        <div className={sidebar && !app ? "shell-col" : "shell-pass"}>
          <main id="main" tabIndex={-1} className={app ? "shell-main app" : "shell-main"}>
            {children}
          </main>
          {footer}
        </div>
      </div>
      <nav className="phone-tabs" aria-label="Pages">
        {[
          { label: "Home", href: "/", current: current === "home" },
          browse,
          following,
          { label: "Profile", href: "/account", current: current === "account" },
        ].map((link) => (
          <a key={link.label} href={link.href} aria-current={link.current ? "page" : undefined}>
            {link.label}
          </a>
        ))}
      </nav>
      <FollowNotice />
      <AuthDialog />
    </>
  );
}
