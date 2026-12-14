// Mentions of the viewer: a count in front of the tab title, and a sound if they chose one, while the
// page is hidden, and a list in the chat column to jump from. Only the live chat uses it; a
// replay shows old messages, so it counts nothing and makes no sound.
import { type RefObject, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { playChime } from "../../chat/chime.ts";
import { withoutHidden } from "../../chat/hidden.ts";
import { mentionsOf, newMentions } from "../../chat/mentions.ts";
import { type ChatLine, initialChat } from "../../chat/room.ts";
import { getSettings, subscribeSettings } from "../../chat/settings.ts";
import { tabTitleOfPage } from "../tab-title.ts";

/** Counts the mentions that arrive while the page is hidden, in the tab title; zero once seen. */
export function useMentionAlerts(
  lines: readonly ChatLine[],
  viewer: string | null,
  status: string,
) {
  const [unread, setUnread] = useState(0);
  // The newest line already looked at; null until the room has joined, so that the history it
  // shows on opening is not news.
  const seen = useRef<number | null>(null);
  const joined = status !== initialChat.status;

  useEffect(() => {
    if (!joined) return;
    if (seen.current === null) {
      seen.current = lines.reduce((newest, line) => Math.max(newest, line.ordinal), -1);
      return;
    }
    const { hidden, mentionSound } = getSettings();
    const { mentions, last } = newMentions(lines, seen.current, viewer);
    seen.current = last;
    const heard = withoutHidden(mentions, hidden);
    if (heard.length === 0 || document.visibilityState !== "hidden") return;
    setUnread((count) => count + heard.length);
    if (mentionSound) playChime();
  }, [lines, viewer, joined]);

  useEffect(() => {
    const shown = () => {
      if (document.visibilityState === "visible") setUnread(0);
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, []);

  useEffect(() => {
    // The page sets the rest of the title; this sets only the count in front of it.
    tabTitleOfPage.setUnread(unread);
    return () => tabTitleOfPage.setUnread(0);
  }, [unread]);
}

/**
 * This session's mentions and replies of the viewer, newest first, leaving out hidden users. A
 * hook, so that the list gets only the mentions: in React's development build every component
 * whose props change has them compared on each render, and the whole log is thousands of lines.
 */
export function useMentions(lines: readonly ChatLine[], viewer: string | null): ChatLine[] {
  const { hidden } = useSyncExternalStore(subscribeSettings, getSettings);
  return useMemo(
    () => mentionsOf(withoutHidden(lines, hidden), viewer).reverse(),
    [lines, hidden, viewer],
  );
}

/**
 * The mentions from `useMentions`, folded behind a button that says how many. A choice scrolls
 * the log to the message through `jump`, if the log still has it.
 */
export function MentionList({
  mentions,
  jump,
}: {
  mentions: readonly ChatLine[];
  jump: RefObject<((id: string) => void) | null>;
}) {
  const [open, setOpen] = useState(false);
  if (mentions.length === 0) return null;
  return (
    <div className="chat-mentions">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        Mentions <span className="chat-mentions-count">{mentions.length}</span>
      </button>
      {open && (
        <ul aria-label="Mentions of you">
          {mentions.map((line) => (
            <li key={line.id}>
              <button type="button" onClick={() => jump.current?.(line.id)}>
                <b>{line.user}</b>: {line.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
