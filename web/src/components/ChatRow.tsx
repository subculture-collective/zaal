// One chat message as a row of the log: the local time, the sender and the text (ChatText.tsx).
import { memo } from "react";
import { isHighlighted } from "../../chat/attention.ts";
import type { CardTarget } from "../../chat/card.ts";
import { formatTime } from "../../chat/clock.ts";
import { type ChatReportTarget, isSelf } from "../../chat/report.ts";
import type { ChatLine } from "../../chat/room.ts";
import type { Clock } from "../../chat/settings.ts";
import type { Emote } from "../emotes.ts";
import { DeleteButton } from "./ChatModerate.tsx";
import { ChatName } from "./ChatName.tsx";
import { ReplyButton, ReplyQuote } from "./ChatReply.tsx";
import { ChatText } from "./ChatText.tsx";

export interface Props {
  line: ChatLine;
  /** The signed-in account's name; null for a guest. */
  viewer: string | null;
  /** The channel's emotes by code, once read. */
  emotes: ReadonlyMap<string, Emote> | undefined;
  /** Words that highlight a message, from the viewer's settings. */
  words: readonly string[];
  /** The hour cycle of the time, from the viewer's settings. */
  clock: Clock;
  /** Gives the row a reply button. */
  onReply?: (line: ChatLine) => void;
  /** Finds the message a reply quotes, by its ID. */
  onQuote: (id: string) => void;
  /** Gives the row a button that deletes the message, for moderators. */
  onDelete?: (line: ChatLine) => void;
  /** Opens a user's card beside their name or a mention, which is the anchor. */
  onUser?: (target: CardTarget, anchor: HTMLElement) => void;
  /** Gives the row a button that reports its message; a guest is asked to sign in. */
  onReport?: (target: ChatReportTarget) => void;
}

/** The local time a message came in, in the viewer's hour cycle. */
export function ChatTime({ ms, clock }: { ms: number; clock: Clock }) {
  return (
    <time className="chat-time" dateTime={new Date(ms).toISOString()}>
      {formatTime(ms, clock)}
    </time>
  );
}

export const ChatRow = memo(function ChatRow({
  line,
  viewer,
  emotes,
  words,
  clock,
  onReply,
  onQuote,
  onUser,
  onDelete,
  onReport,
}: Props) {
  const classes = ["chat-row"];
  if (line.pending) classes.push("pending");
  if (line.ordinal % 2) classes.push("odd");
  if (line.deleted) classes.push("deleted");
  else if (isHighlighted(line, viewer, words)) classes.push("mentions-viewer");
  return (
    <li data-id={line.id} data-received-at={line.receivedAtMs} className={classes.join(" ")}>
      {line.reply && <ReplyQuote reply={line.reply} onQuote={onQuote} />}
      <ChatTime ms={line.receivedAtMs} clock={clock} />{" "}
      <ChatName
        user={line.user}
        color={line.color}
        badges={line.badges}
        onOpen={
          onUser &&
          ((anchor) =>
            onUser(
              {
                name: line.user,
                userId: line.userId,
                color: line.color,
                badges: line.badges,
              },
              anchor,
            ))
        }
      />
      : <ChatText text={line.text} emotes={emotes} onUser={onUser} />
      {line.pending && <span className="chat-note"> (waiting for review)</span>}
      {line.deleted && (
        <span className="chat-note">{line.text ? " (deleted)" : "message deleted"}</span>
      )}
      {onReport && line.userId && !line.pending && !line.deleted && !isSelf(viewer, line.user) && (
        <button
          type="button"
          className="chat-report-button"
          aria-label={`Report what ${line.user} said`}
          title="Report"
          onClick={() => onReport({ kind: "message", line })}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M3.5 14V2.5h8l-1.5 3 1.5 3h-8" />
          </svg>
        </button>
      )}
      {onReply && !line.pending && !line.deleted && <ReplyButton line={line} onReply={onReply} />}
      {onDelete && !line.pending && !line.deleted && (
        <DeleteButton line={line} onDelete={onDelete} />
      )}
    </li>
  );
});
