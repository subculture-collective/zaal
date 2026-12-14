// The card beside a sidebar channel row (#402): the channel, its category, its title and a live dot
// with the viewers, or Offline. One card at a time, so one hook for a whole list of rows. The rules
// for when it shows and where it goes are in hover-card.ts.
import {
  type FocusEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type CardChannel, cardPlacement, cardView, createHoverCard } from "../hover-card.ts";
import { Avatar } from "./Avatar.tsx";

/** What a row spreads onto its link to open the card. */
export interface RowProps {
  ref: (element: HTMLAnchorElement | null) => void;
  "aria-describedby": string | undefined;
  onPointerEnter: (event: PointerEvent) => void;
  onPointerLeave: () => void;
  onFocus: (event: FocusEvent) => void;
  onBlur: () => void;
}

/**
 * `channels` are the rows now listed. Spread `rowProps(broadcast)` on each row's link and render
 * `card` once, after the list.
 */
export function useSideCard(channels: CardChannel[]) {
  const [shown, setShown] = useState<string>();
  const [hover] = useState(() =>
    createHoverCard(setShown, {
      set: (run, ms) => setTimeout(run, ms),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    }),
  );
  const id = useId();
  const rows = useRef(new Map<string, HTMLElement>());
  const element = useRef<HTMLDivElement>(null);
  const channel = shown === undefined ? undefined : channels.find((c) => c.broadcast === shown);

  /** Puts the card beside its row, inside the window. */
  const place = () => {
    const row = shown === undefined ? undefined : rows.current.get(shown);
    const card = element.current;
    if (!row || !card) return;
    const spot = cardPlacement(
      row.getBoundingClientRect(),
      { width: card.offsetWidth, height: card.offsetHeight },
      { width: document.documentElement.clientWidth, height: window.innerHeight },
    );
    card.style.left = `${spot.left}px`;
    card.style.top = `${spot.top}px`;
  };
  // Before the browser paints, so the card never shows at its first spot. Rows move when the list
  // changes, so it runs after every render while a card shows.
  useLayoutEffect(place);

  useEffect(() => {
    if (shown === undefined) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") hover.escape();
    };
    document.addEventListener("keydown", onKey);
    // The list or the page scrolled under it: the card follows its row.
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  });
  // A row that left the list (the channel went offline and was hidden, or Show less) takes its card.
  useEffect(() => {
    if (shown !== undefined && !channel) hover.close();
  });
  useEffect(() => () => hover.close(), [hover]);

  const rowProps = (broadcast: string): RowProps => ({
    ref: (element) => {
      if (element) rows.current.set(broadcast, element);
      else rows.current.delete(broadcast);
    },
    "aria-describedby": channel && shown === broadcast ? id : undefined,
    // A touch has no hover; a tap goes straight to the channel.
    onPointerEnter: (event) => {
      if (event.pointerType !== "touch") hover.pointerEnter(broadcast);
    },
    onPointerLeave: () => hover.pointerLeave(broadcast),
    onFocus: () => hover.focus(broadcast),
    onBlur: () => hover.blur(broadcast),
  });

  const view = channel && cardView(channel);
  const card = view && (
    // The card is information tied to its row by aria-describedby. Nothing in it acts, so it is not
    // in the tab order, and it never takes focus. The pointer may rest on it (WCAG 1.4.13).
    <div
      ref={element}
      id={id}
      role="tooltip"
      className="side-card"
      onPointerEnter={() => hover.cardEnter()}
      onPointerLeave={() => hover.cardLeave()}
    >
      <div className="side-card-head">
        <Avatar name={view.name} url={channel?.avatar_url} className="side-badge" />
        <p className="side-card-name">{view.name}</p>
      </div>
      {view.category && <p className="side-card-category">{view.category}</p>}
      {view.title && <p className="side-card-title">{view.title}</p>}
      <p className="side-card-status" data-live={view.live || undefined}>
        {view.live && <span className="sr">Live, </span>}
        {view.status}
      </p>
    </div>
  );
  return { rowProps, card };
}
