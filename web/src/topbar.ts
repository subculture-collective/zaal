// The top bar's links (#381). Following and Browse sit in the bar, with the current page marked;
// About Zaal, Docs, Source and Support are in the More menu, with the theme choice.

/** The page a Shell is drawing; the bar marks the link that leads to it. */
export type Section = "home" | "directory" | "category" | "following" | "account";

export interface BarLink {
  label: string;
  href: string;
  current: boolean;
}

/** Following and Browse. Browse is current on the directory and on a category page. */
export function barLinks(current: Section | undefined): BarLink[] {
  return [
    { label: "Following", href: "/following.html", current: current === "following" },
    {
      label: "Browse",
      href: "/directory.html",
      current: current === "directory" || current === "category",
    },
  ];
}

export interface MoreLink {
  label: string;
  href: string;
}

/** The More menu's links, above its theme choice. Support is the page the site and docs name. */
export const moreLinks: MoreLink[] = [
  { label: "About Zaal", href: "/about" },
  { label: "Docs", href: "/docs/" },
  { label: "Source", href: "https://github.com/subculture-collective/zaal" },
  { label: "Support", href: "https://subcult.tv/support" },
];

/**
 * The item to focus after a key press in a menu of `count` items, from the one at `index` (-1 when
 * none has focus): the arrows step and wrap, Home and End jump. Undefined for any other key.
 */
export function menuTarget(key: string, index: number, count: number): number | undefined {
  if (count <= 0) return undefined;
  switch (key) {
    case "ArrowDown":
      return index < 0 ? 0 : (index + 1) % count;
    case "ArrowUp":
      return index < 0 ? count - 1 : (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return undefined;
  }
}
