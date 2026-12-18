// The chat log: only the rows in view are mounted. It follows the newest message until the
// viewer scrolls up, or, by the viewer's setting, while a mouse pointer is over it; then it holds
// still and offers a button back to the end. The arithmetic is in web/chat/virtual.ts.
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { withoutHidden } from "../../chat/hidden.ts";
import { logClasses } from "../../chat/log-classes.ts";
import type { ChatLine } from "../../chat/room.ts";
import { getSettings, subscribeSettings } from "../../chat/settings.ts";
import { LogView } from "../../chat/virtual.ts";
import { useLinkPreview } from "./ChatPreview.tsx";
import { ChatRow, type Props as RowProps } from "./ChatRow.tsx";
import { useBadges } from "./Levels.tsx";
import { useChatShortcuts } from "./useChatShortcuts.ts";

interface Props extends Omit<RowProps, "line" | "onQuote" | "words" | "clock"> {
  levelChannel?: string;
  levelRevision?: number;
  id: string;
  lines: readonly ChatLine[];
  /** A user's card, drawn in the log's box beside its name and part of the log for hover. */
  children?: ReactNode;
  /** Set to the function that scrolls to a message by its ID, for lists that point into the log. */
  jump?: RefObject<((id: string) => void) | null>;
}

export function ChatLog({
  id,
  lines: all,
  jump,
  children,
  levelChannel,
  levelRevision,
  ...row
}: Props) {
  const list = useRef<HTMLUListElement>(null);
  const settings = useSyncExternalStore(subscribeSettings, getSettings);
  const lines = useMemo(() => withoutHidden(all, settings.hidden), [all, settings.hidden]);
  const [view] = useState(() => new LogView());
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  // Where the log was last scrolled to from here, to tell the viewer's scrolling apart; -1
  // when the next position is ours to set whatever it is now.
  const placed = useRef(-1);
  view.update(lines);
  const { start, end, above, below } = view.slice();
  const badges = useBadges(levelChannel, levelRevision, lines.slice(start, end));
  const { paused, pausedBy, unseen } = view;
  // controld gives link previews to accounts only, and the viewer may turn them off.
  const preview = useLinkPreview(row.viewer !== null && settings.linkPreviews);

  // Rows mounted on the way back to the end are old news, so announcing starts a frame later.
  const [live, setLive] = useState(true);
  if (paused && live) setLive(false);
  useEffect(() => {
    if (paused || live) return;
    const frame = requestAnimationFrame(() => setLive(true));
    return () => cancelAnimationFrame(frame);
  }, [paused, live]);

  // The viewer let the log go with its button: it follows until the pointer leaves.
  const released = useRef(false);

  /** Holds the log where it is while the pointer is over it; a log that fits has nothing to hold. */
  function hover(log: HTMLUListElement | null): void {
    if (released.current || !log || log.scrollHeight <= log.clientHeight) return;
    if (view.hover(log.scrollTop)) redraw();
  }

  function unhover(): void {
    if (view.unhover()) {
      placed.current = -1;
      redraw();
    }
  }

  /** Takes a scroll the viewer made; false when there was none. */
  function read(log: HTMLUListElement): boolean {
    if (placed.current < 0 || Math.abs(log.scrollTop - placed.current) < 1) return false;
    placed.current = log.scrollTop;
    view.scrolled(log.scrollTop, log.scrollHeight - log.scrollTop - log.clientHeight < 4);
    return true;
  }

  /** Measures the mounted rows and scrolls the log to where it belongs. */
  function sync(log: HTMLUListElement): void {
    // Hidden: nothing to measure, and the browser may move the scroll position meanwhile.
    if (!log.clientHeight) {
      placed.current = -1;
      return;
    }
    // The viewer may have scrolled up with the scroll event still to come. At the very end,
    // the browser moved it there itself, as rows left.
    let changed = log.scrollTop < log.scrollHeight - log.clientHeight - 1 && read(log);
    changed = view.resize(log.clientHeight) || changed;
    for (const row of log.children as HTMLCollectionOf<HTMLElement>) {
      changed = view.measure(row.dataset.id ?? "", row.getBoundingClientRect().height) || changed;
    }
    if (view.paused && log.scrollHeight <= log.clientHeight) {
      view.follow();
      changed = true;
    }
    if (changed) redraw();
    // At once, so nothing is painted out of place. Only mounted rows were measured, so the
    // space around them still fits.
    const top = view.top() ?? log.scrollHeight - log.clientHeight;
    if (Math.abs(log.scrollTop - top) >= 1) log.scrollTop = top;
    placed.current = log.scrollTop;
  }

  // After every render, and when the log or a row changes size, as when an image loads.
  useLayoutEffect(() => {
    const log = list.current;
    if (!log) return;
    sync(log);
    const observer = new ResizeObserver(() => sync(log));
    observer.observe(log);
    for (const row of log.children) observer.observe(row, { box: "border-box" });
    return () => observer.disconnect();
  });

  /** Lets the log go to the newest message, as its button does. */
  function toNewest(): void {
    if (!view.paused) return;
    view.follow();
    released.current = true;
    placed.current = -1;
    redraw();
  }
  useChatShortcuts({ newest: toNewest });

  // Flashes a message, and first pauses the log at it if it is out of view. Nothing happens
  // when it is no longer loaded. Stable, so that rows do not render again.
  const find = useCallback(
    (message: string) => {
      const log = list.current;
      if (!log) return;
      const mounted = () => log.querySelector(`[data-id="${message}"]`);
      if (!inView(log, mounted())) {
        if (!view.jumpTo(message)) return;
        placed.current = -1;
        flushSync(redraw);
      }
      mounted()?.animate([{ background: "var(--rule)" }, { background: "transparent" }], 1500);
    },
    [view],
  );

  useEffect(() => {
    if (!jump) return;
    jump.current = find;
    return () => {
      jump.current = null;
    };
  }, [jump, find]);
  // Only a mouse: a touch has no hover, and a pen's would pause chat as it nears the screen.
  const pointer =
    settings.pause === "hover"
      ? {
          onPointerOver: (event: PointerEvent<HTMLDivElement>) => {
            if (event.pointerType !== "mouse") return;
            const target = event.target as Element;
            // A link's preview belongs to the row under it, and a user's card to its name.
            if (target.closest(".chat-log, .chat-jump, .chat-preview, .chat-card")) {
              hover(list.current);
            } else unhover();
          },
          onPointerLeave: () => {
            released.current = false;
            unhover();
          },
        }
      : {};

  return (
    <div className="chat-log-box" {...pointer}>
      <ul
        id={id}
        ref={list}
        className={`chat-log ${logClasses(settings)}`}
        aria-live={live && !paused ? "polite" : "off"}
        style={{ "--above": `${above}px`, "--below": `${below}px` } as CSSProperties}
        onScroll={(event) => {
          if (read(event.currentTarget)) redraw();
        }}
        {...preview.handlers}
      >
        {lines.slice(start, end).map((line) =>
          line.gap || line.notice ? (
            <li key={line.id} data-id={line.id} className={line.gap ? "chat-gap" : "chat-notice"}>
              {line.text}
            </li>
          ) : (
            <ChatRow
              level={badges[line.userId]}
              key={line.id}
              line={line}
              onQuote={find}
              words={settings.words}
              clock={settings.clock}
              {...row}
            />
          ),
        )}
      </ul>
      {preview.card}
      {children}
      {paused && (
        <button type="button" className="btn fill chat-jump" onClick={toNewest}>
          {jumpLabel(pausedBy, unseen)}
        </button>
      )}
    </div>
  );
}

/** The button's words: why the log is held, and how many messages wait. */
function jumpLabel(by: "scroll" | "hover" | null, unseen: number): string {
  const waiting = `${unseen} new message${unseen === 1 ? "" : "s"}`;
  if (by === "hover") return unseen === 0 ? "Chat paused" : `Chat paused: ${waiting}`;
  return unseen === 0 ? "Back to the end" : waiting;
}

/** Whether a row is wholly in view. */
function inView(log: Element, row: Element | null): boolean {
  if (!row) return false;
  const { top, bottom } = log.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  return box.top >= top && box.bottom <= bottom;
}
