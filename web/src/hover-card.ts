// The hover card beside a sidebar channel row (#402): what it says, where it goes, and when it
// shows and hides. No React and no DOM here; components/SideCard.tsx connects it.

/** What the card needs of a channel; a followed channel and a directory entry both have it. */
export interface CardChannel {
  broadcast: string;
  name: string;
  live: boolean;
  viewers: number;
  category: string;
  title: string;
  /** The channel's avatar address; empty or missing for none. */
  avatar_url?: string;
}

export interface CardView {
  name: string;
  /** Empty when the channel has not said. */
  category: string;
  /** One line of text, empty when unset. The page cuts it at two lines. */
  title: string;
  live: boolean;
  /** "3 viewers" for a live channel, "Offline" for the rest. */
  status: string;
}

function viewerCount(count: number): string {
  return `${count} ${count === 1 ? "viewer" : "viewers"}`;
}

/** The words on the card. An offline channel keeps whatever else is known. */
export function cardView(channel: CardChannel): CardView {
  return {
    name: channel.name,
    category: channel.category.trim(),
    title: channel.title.replace(/\s+/g, " ").trim(),
    live: channel.live,
    status: channel.live ? viewerCount(channel.viewers) : "Offline",
  };
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface Size {
  width: number;
  height: number;
}

/** The space between the row and the card, and the card and the window's edge. */
export const GAP = 8;
export const MARGIN = 8;

/**
 * Where the card goes, as its top left corner in window coordinates: to the right of the row, level
 * with its top, and pulled up when it would run past the bottom. When the right side has no room it
 * flips to the left of the row; when neither has room it stays inside the window.
 */
export function cardPlacement(
  row: Rect,
  card: Size,
  view: Size,
): { left: number; top: number; side: "right" | "left" } {
  const clamp = (value: number, low: number, high: number) =>
    Math.max(low, Math.min(value, Math.max(low, high)));
  let side: "right" | "left" = "right";
  let left = row.right + GAP;
  if (left + card.width > view.width - MARGIN) {
    const flipped = row.left - GAP - card.width;
    if (flipped >= MARGIN) {
      side = "left";
      left = flipped;
    }
  }
  return {
    left: clamp(left, MARGIN, view.width - MARGIN - card.width),
    top: clamp(row.top, MARGIN, view.height - MARGIN - card.height),
    side,
  };
}

/** How long the pointer rests on a row before its card shows. */
export const SHOW_DELAY_MS = 300;
/** How long a card stays after the pointer leaves, so the pointer can cross to the card. */
export const HIDE_GRACE_MS = 150;

export interface Timers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/**
 * Decides which row's card shows, if any. The pointer shows it after a short rest and hides it a
 * moment after it leaves both the row and the card; keyboard focus shows it at once and blur hides
 * it; Escape hides it and keeps the focus where it is. `onChange` hears each change of the row
 * whose card shows (the broadcast), or undefined.
 */
export function createHoverCard(
  onChange: (shown: string | undefined) => void,
  timers: Timers,
  delays = { show: SHOW_DELAY_MS, hide: HIDE_GRACE_MS },
) {
  let shown: string | undefined;
  let pointer: string | undefined;
  let focus: string | undefined;
  let overCard = false;
  let showTimer: unknown;
  let hideTimer: unknown;

  const stopShow = () => {
    timers.clear(showTimer);
    showTimer = undefined;
  };
  const stopHide = () => {
    timers.clear(hideTimer);
    hideTimer = undefined;
  };
  const set = (id: string | undefined) => {
    if (id === shown) return;
    shown = id;
    if (id === undefined) overCard = false;
    onChange(id);
  };
  /** Hides after the grace, unless the pointer or focus still holds the card. */
  const hideSoon = () => {
    if (shown === undefined || hideTimer !== undefined) return;
    hideTimer = timers.set(() => {
      hideTimer = undefined;
      if (overCard || pointer === shown || focus === shown) return;
      set(undefined);
    }, delays.hide);
  };

  return {
    shown: () => shown,
    pointerEnter(id: string) {
      pointer = id;
      if (id === shown) {
        stopHide();
        return;
      }
      stopShow();
      showTimer = timers.set(() => {
        showTimer = undefined;
        if (pointer === id) set(id);
      }, delays.show);
    },
    pointerLeave(id: string) {
      if (pointer === id) pointer = undefined;
      stopShow();
      if (!overCard) hideSoon();
    },
    cardEnter() {
      overCard = true;
      stopHide();
    },
    cardLeave() {
      overCard = false;
      hideSoon();
    },
    focus(id: string) {
      focus = id;
      stopShow();
      stopHide();
      set(id);
    },
    blur(id: string) {
      if (focus === id) focus = undefined;
      if (shown === id && pointer !== id) {
        stopHide();
        set(undefined);
      }
    },
    /** Hides the card; true when one was showing, so the caller knows the key was used. */
    escape(): boolean {
      stopShow();
      stopHide();
      const was = shown !== undefined;
      set(undefined);
      return was;
    },
    /** Hides the card and drops any wait, as when the page scrolls or the component goes. */
    close() {
      stopShow();
      stopHide();
      pointer = undefined;
      set(undefined);
    },
  };
}
