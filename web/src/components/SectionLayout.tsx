// A page in sections, with a sidebar that lists them: the account page and the producer desk.
// The open section is the address fragment, so a link opens it and the back button returns to
// the one before. Every panel stays mounted and the others are hidden, so a half-filled form, an
// enrolment in progress or a live feed survives a trip to another section. A section with an
// href (sections.ts) is a page of its own: the list links to it and it has no panel.

import { type ReactNode, useEffect, useRef } from "react";
import { Link, useLocation } from "react-router";
import { appPath } from "../routes.ts";
import { type Section, sectionFromHash } from "../sections.ts";
import "../styles/sections.css";

/** Page is the sections that open here: every Id but those with an href. */
interface Props<Id extends string, Page extends Id = Id> {
  /** The page's name, above the list. */
  title: string;
  /** Names the sidebar for assistive technology. */
  label: string;
  /** The page's status, beside the open section's heading. */
  status: ReactNode;
  /** Anything that comes before the open section, such as a prompt. */
  notice?: ReactNode;
  sections: readonly Section<Id>[];
  panels: Record<Page, ReactNode>;
  /** Related pages, under the sections. */
  links: readonly { label: string; href: string }[];
}

export function SectionLayout<Id extends string, Page extends Id = Id>({
  title,
  label,
  status,
  notice,
  sections,
  panels,
  links,
}: Props<Id, Page>) {
  const { hash, search } = useLocation();
  const selected = sectionFromHash(hash, sections);
  const nav = useRef<HTMLElement>(null);

  // On a phone the list is one row that scrolls sideways. Keep the open section in view.
  useEffect(() => {
    const link = nav.current?.querySelector<HTMLElement>(`[data-id="${selected}"]`);
    if (nav.current && link) nav.current.scrollLeft = link.offsetLeft - 16;
  }, [selected]);

  const open = sections.find((section) => section.id === selected) ?? sections[0];
  const groups = [...new Set(sections.map((section) => section.group))];
  return (
    <div className="sections">
      <nav ref={nav} className="sections-nav" aria-label={label}>
        <p className="sections-title">{title}</p>
        {groups.map((group) => (
          <div key={group} className="sections-group">
            <h2>{group}</h2>
            <ul>
              {sections
                .filter((section) => section.group === group)
                .map(({ id, label, href }) => (
                  <li key={id}>
                    <Link
                      data-id={id}
                      to={href ?? { search, hash: id }}
                      // Stage is a document of its own, which the router would not find.
                      reloadDocument={href !== undefined && !appPath(href)}
                      aria-current={id === selected ? "page" : undefined}
                    >
                      {label}
                    </Link>
                  </li>
                ))}
            </ul>
          </div>
        ))}
        {links.length > 0 && (
          <ul className="sections-links">
            {links.map(({ label, href }) => (
              <li key={href}>
                <Link to={href}>{label}</Link>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <div className="sections-page">
        <header className="sections-head">
          <div>
            <h1>{open.label}</h1>
            <p className="quiet">{open.about}</p>
          </div>
          <div className="sections-status">{status}</div>
        </header>
        {notice}
        {sections
          .filter(({ href }) => !href)
          .map(({ id }) => (
            <div key={id} data-section={id} hidden={id !== selected}>
              {panels[id as Page]}
            </div>
          ))}
      </div>
    </div>
  );
}
