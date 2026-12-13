// The user card: opened from a name or mention in the log and placed beside it, with the user's
// name and badges and their latest messages in the channel. It is not modal: the log and the send
// box keep working while it is open. Escape or × closes it and gives the focus back to the name.
// It is in the log box, above or below its anchor, wherever there is more room. Rows leave the DOM
// as the log scrolls, so when the anchor does, or scrolls out of the log's view, the card closes:
// it never stays up pointing at a different message. The panel holds it, not the row, as the row
// may leave the DOM. The data is in web/chat/card.ts, and hiding a user in web/chat/hidden.ts.
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { type Card, type CardTarget, cardIdentity, type Lookup } from "../../chat/card.ts";
import { toggleHidden } from "../../chat/hidden.ts";
import type { ChatReportTarget } from "../../chat/report.ts";
import { getSettings, subscribeSettings, updateSettings } from "../../chat/settings.ts";
import type { Emote } from "../emotes.ts";
import { type Moderation, ModerationPanel } from "./ChatModerate.tsx";
import { ChatName } from "./ChatName.tsx";

import { ChatText } from "./ChatText.tsx";

/** The tallest the card gets, the least room worth placing it in, and its gap to the edges. */
const MAX_HEIGHT = 480;
const MIN_HEIGHT = 96;
const GAP = 4;
const EDGE = 8;

interface Props {
  target: CardTarget;
  /** The name or mention it was opened from, in a row of the log. */
  anchor: HTMLElement;
  lookup: Lookup;
  /** The signed-in account's name; null for a guest. */
  viewer: string | null;
  /** Gives moderators the controls to time out and ban. */
  moderation?: Moderation;
  /** The channel's emotes by code, once read. */
  emotes: ReadonlyMap<string, Emote> | undefined;
  /** Opens the report dialog, over the card. */
  report: (target: ChatReportTarget) => void;
  close: () => void;
}

export function ChatCard({
  target,
  anchor,
  lookup,
  viewer,
  moderation,
  emotes,
  report,
  close,
}: Props) {
  const { hidden } = useSyncExternalStore(subscribeSettings, getSettings);
  const root = useRef<HTMLDivElement>(null);
  // The log's box, found once: the anchor may leave the DOM, and the card stays with the box.
  const [home] = useState(() => anchor.closest(".chat-log-box"));
  // Set when the viewer hides the user, whose rows then leave the log with the anchor.
  const pinned = useRef(false);
  const [card, setCard] = useState<Card | null>(null);
  const [error, setError] = useState("");
  // A hidden user's messages are listed only once the viewer asks.
  const [reveal, setReveal] = useState(false);

  useEffect(() => {
    let current = true;
    setCard(null);
    setError("");
    setReveal(false);
    lookup(target).then(
      (found) => current && setCard(found),
      (failure: Error) => current && setError(failure.message),
    );
    return () => {
      current = false;
    };
  }, [lookup, target]);

  // The reader's place moves into the card, and back to the name when it closes, unless the
  // focus went elsewhere meanwhile, to the send box for one. The card is gone by then, so
  // the focus is on the page when it was still in the card.
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if (anchor.isConnected && (!active || active === document.body)) {
        anchor.focus({ preventScroll: true });
      }
    };
  }, [anchor]);

  useEffect(() => {
    // From inside the card, or from the page when its own button went, as Unban does.
    const key = (event: globalThis.KeyboardEvent) => {
      const active = document.activeElement;
      const here = !active || active === document.body || root.current?.contains(active);
      if (event.key === "Escape" && here) close();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [close]);

  /** Puts the card above or below the anchor, or closes it if the anchor is out of view. */
  const place = useCallback(() => {
    const element = root.current;
    const box = element?.parentElement;
    const log = box?.querySelector(".chat-log");
    if (!element || !box || !log) return;
    // Hiding the user takes their rows out, and the card stays where it was until it is closed.
    if (!anchor.isConnected && pinned.current) return;
    const at = anchor.getBoundingClientRect();
    const view = log.getBoundingClientRect();
    if (!anchor.isConnected || at.bottom <= view.top || at.top >= view.bottom) {
      close();
      return;
    }
    const room = box.getBoundingClientRect();
    const below = view.bottom - at.bottom - GAP - EDGE;
    const above = at.top - view.top - GAP - EDGE;
    // Its natural height, to see which side it fits on; else the side with more room.
    element.style.maxHeight = `${MAX_HEIGHT}px`;
    const under = element.offsetHeight <= below || below >= above;
    element.style.maxHeight = `${Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, under ? below : above))}px`;
    const left = Math.min(at.left - room.left, room.width - element.offsetWidth - EDGE);
    element.style.left = `${Math.max(EDGE, left)}px`;
    element.style.top = under ? `${at.bottom - room.top + GAP}px` : "auto";
    element.style.bottom = under ? "auto" : `${room.bottom - at.top + GAP}px`;
  }, [anchor, close]);

  // After every render, as the card's own content changes its height, and as the log moves.
  useLayoutEffect(place);
  useEffect(() => {
    const element = root.current;
    const box = element?.parentElement;
    const log = box?.querySelector(".chat-log");
    if (!element || !box || !log) return;
    log.addEventListener("scroll", place, { passive: true });
    const resized = new ResizeObserver(place);
    resized.observe(box);
    resized.observe(element);
    // A row that leaves the log with no scrolling, as when the viewer hides its sender.
    const rows = new MutationObserver(place);
    rows.observe(log, { childList: true });
    return () => {
      log.removeEventListener("scroll", place);
      resized.disconnect();
      rows.disconnect();
    };
  }, [place]);

  const who = cardIdentity(target, card);
  const heading = useId();
  const user = { id: who.userId, name: target.name };
  const isHidden = hidden.some((other) => other.id === user.id);
  // Acting on yourself would leave nothing to read, or is refused, and the service must know
  // the account.
  const others = user.id && viewer?.toLowerCase() !== target.name.toLowerCase();
  const loading = !error && !card;
  if (!home) return null;
  return createPortal(
    <div
      ref={root}
      className="chat-card"
      role="dialog"
      aria-labelledby={heading}
      aria-busy={loading}
      tabIndex={-1}
    >
      <header>
        <h3 id={heading}>
          <ChatName user={target.name} color={who.color ?? "teal"} badges={who.badges} />
        </h3>
        <button type="button" className="chat-card-close" aria-label="Close" onClick={close}>
          ×
        </button>
      </header>
      {loading && !user.id && viewer?.toLowerCase() !== target.name.toLowerCase() && (
        // The buttons below wait for the account, which a mention has only once it is read.
        <div className="chat-card-skeleton-action" aria-hidden="true" />
      )}
      {others && (
        <button
          type="button"
          className="btn chat-card-hide"
          onClick={() => {
            if (!isHidden) pinned.current = true;
            updateSettings({ hidden: toggleHidden(hidden, user) });
          }}
        >
          {isHidden ? "Show messages" : "Hide messages"}
        </button>
      )}
      {others && (
        <button
          type="button"
          className="btn chat-card-report"
          onClick={() => report({ kind: "user", userId: user.id, name: target.name })}
        >
          Report user
        </button>
      )}
      {others && moderation && (
        <ModerationPanel moderation={moderation} userId={user.id} name={target.name} />
      )}
      {error && (
        <p className="chat-card-note" role="alert">
          Could not read their messages: {error}
        </p>
      )}
      {loading && (
        <>
          <h4>Latest messages</h4>
          <div className="chat-card-skeleton" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </>
      )}
      {card && card.messages.length === 0 && (
        <p className="chat-card-note" role="status">
          No recent messages from {target.name} in this channel.
        </p>
      )}
      {card && card.messages.length > 0 && isHidden && !reveal && (
        <>
          <p className="chat-card-note">You hid {target.name}, so their messages are not listed.</p>
          <button type="button" className="btn" onClick={() => setReveal(true)}>
            List them anyway
          </button>
        </>
      )}
      {card && card.messages.length > 0 && (!isHidden || reveal) && (
        <>
          <h4>Latest messages</h4>
          <ol className="chat-card-messages">
            {card.messages.map((message) => (
              <li key={message.id}>
                <time dateTime={new Date(message.received_at_ms).toISOString()}>
                  {new Date(message.received_at_ms).toLocaleTimeString()}
                </time>{" "}
                <ChatText text={message.text} emotes={emotes} />
                {others && (
                  <button
                    type="button"
                    className="chat-card-report-message"
                    aria-label={`Report “${message.text.slice(0, 40)}”`}
                    title="Report"
                    onClick={() =>
                      report({
                        kind: "message",
                        line: {
                          id: message.id,
                          userId: user.id,
                          user: target.name,
                          text: message.text,
                          receivedAtMs: message.received_at_ms,
                        },
                      })
                    }
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                      <path d="M3.5 14V2.5h8l-1.5 3 1.5 3h-8" />
                    </svg>
                  </button>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>,
    home,
  );
}

/** Which user's card is open, and a way to open one. `open` is stable, for the memoized rows. */
export function useCard(
  lookup: Lookup | undefined,
  viewer: string | null,
  moderation: Moderation | undefined,
  emotes: ReadonlyMap<string, Emote> | undefined,
  report: (target: ChatReportTarget) => void,
): {
  open: (target: CardTarget, anchor: HTMLElement) => void;
  dialog: ReactNode;
} {
  const [shown, setShown] = useState<{
    target: CardTarget;
    anchor: HTMLElement;
    n: number;
  } | null>(null);
  const opened = useRef(0);
  const open = useCallback((target: CardTarget, anchor: HTMLElement) => {
    setShown({ target, anchor, n: ++opened.current });
  }, []);
  const close = useCallback(() => setShown(null), []);
  return {
    open,
    dialog: shown && lookup && (
      <ChatCard
        // Another name, or the same one again, starts a card of its own.
        key={shown.n}
        target={shown.target}
        anchor={shown.anchor}
        lookup={lookup}
        viewer={viewer}
        moderation={moderation}
        emotes={emotes}
        report={report}
        close={close}
      />
    ),
  };
}
