// The chat panel: a stream's messages as they arrive, and a box to send. Used on its own by
// the pop-out chat page and beside the video on the watch page.

import {
  type FormEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type Command, type Parsed, parseCommand } from "../../chat/commands.ts";
import {
  countChars,
  followersOpenAt,
  formatWait,
  MAX_CHARS,
  roomRules,
  sendBlock,
} from "../../chat/composer.ts";
import {
  loadDraft,
  loadSent,
  type Recall,
  rememberSent,
  saveDraft,
  step,
} from "../../chat/drafts.ts";
import { insertAt, type Spacing } from "../../chat/insert.ts";
import { followerLabel } from "../../chat/modes.ts";
import { type ChatLine, ChatRoom, initialChat, type RoomRules } from "../../chat/room.ts";
import { channelOf } from "../channel.ts";
import type { ChatConfig } from "../config.ts";
import { isFollowing } from "../follows.ts";
import type { Held } from "../moderation.ts";
import { PointBalance } from "./PointBalance.tsx";
import { ChatPrediction } from "./Predictions.tsx";
import "../styles/chat.css";
import { useChatRules } from "../chat-rules.ts";
import { startPoll } from "../polls.ts";
import { sessionChanged } from "../viewer.ts";
import { useCard } from "./ChatCard.tsx";
import { useEmotes } from "./ChatEmote.tsx";
import { ChatLog } from "./ChatLog.tsx";
import { MentionList, useMentionAlerts, useMentions } from "./ChatMentions.tsx";
import { useDelete } from "./ChatModerate.tsx";
import { ChatPicker } from "./ChatPicker.tsx";
import { ReplyingTo, useReply } from "./ChatReply.tsx";
import { useReport } from "./ChatReport.tsx";
import { ChatRulesCard } from "./ChatRules.tsx";
import { useCompletion } from "./ChatSuggest.tsx";
import { FollowButton } from "./FollowButton.tsx";
import { ChatGiveaway } from "./Giveaway.tsx";
import { ChatPoll } from "./Polls.tsx";
import { useChatShortcuts } from "./useChatShortcuts.ts";
import { useFollows } from "./useFollows.ts";

interface Props {
  config: ChatConfig;
  /** Prefixed to the panel's element ids, so a page can hold it beside others ("chat-"). */
  idPrefix?: string;
  /** Told of the panel's room, and of null when it goes, for the settings menu's channel modes. */
  onRoom?: (room: ChatRoom | null) => void;
}

export function ChatPanel({ config, idPrefix = "", onRoom }: Props) {
  const room = useRoom(config);
  useEffect(() => {
    onRoom?.(room);
    return () => onRoom?.(null);
  }, [room, onRoom]);
  const {
    status,
    lines,
    dropped,
    levelRevision,
    pollRevision,
    giveawayRevision,
    canSend,
    viewer,
    room: rules,
    sendError,
    held,
  } = useSyncExternalStore(room?.subscribe ?? noUpdates, room?.getState ?? (() => initialChat));
  const emotes = useEmotes(config.channel);
  const channel = channelOf(config.channel.replace(/^chat:/, ""));
  const chatRules = useChatRules(config.channel);
  const moderation = rules.moderator ? room : null;
  const report = useReport(config.channel, viewer);
  const card = useCard(room?.lookup, viewer, moderation ?? undefined, emotes, report.open);
  const remove = useDelete(moderation);
  const [text, setText] = useDraft(config.channel);
  const { replyTo, setReplyTo, box } = useReply(config.channel);
  useMentionAlerts(lines, viewer, status);
  const mentions = useMentions(lines, viewer);
  // The log's way of scrolling to a message, for the list of mentions.
  const jump = useRef<((id: string) => void) | null>(null);
  const writable = canSend && !rules.banned;
  useChatShortcuts({ box: writable ? () => box.current?.focus() : undefined });
  // Where Up and Down have got to in the viewer's sent messages.
  const recall = useRef<Recall>(null);
  const now = useClock(rules);
  const block = canSend ? sendBlock(rules, now) : null;
  const chars = countChars(text);
  const tooLong = chars > MAX_CHARS;
  const caret = useRef<number | null>(null);
  // What the last slash command said, under the box until the next send.
  const [note, setNote] = useState<Note | null>(null);
  // Where the cursor goes once the box shows the text put into it.
  useLayoutEffect(() => {
    if (caret.current !== null) box.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });

  /** Replaces the box's text from `start` to `end`; false if the result would be too long. */
  function put(start: number, end: number, piece: string, spacing: Spacing): boolean {
    const next = insertAt(text, start, end, piece, spacing);
    if (!next) return false;
    setText(next.text);
    caret.current = next.caret;
    recall.current = null;
    return true;
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (block || tooLong || rules.warning) return;
    if (text.includes("zaal_watch_")) {
      setNote({ text: "Keep private watch links out of chat.", error: true });
      return;
    }
    setNote(null);
    const command = parseCommand(text, rules.moderator);
    if (command) return run(command);
    const sent = text;
    const parent = replyTo;
    setText("");
    setReplyTo(null);
    recall.current = null;
    try {
      if (!room) throw new Error("not connected");
      await room.send(sent, parent?.id);
      rememberSent(session(), sent);
    } catch {
      setText((current) => current || sent);
      if (parent) setReplyTo(parent);
    }
  }

  /** Carries out a slash command; on failure the text stays in the box and the note says why. */
  async function run(command: Parsed) {
    if (command.kind === "error") return setNote({ text: command.text, error: true });
    const sent = text;
    setText("");
    recall.current = null;
    rememberSent(session(), sent);
    if (command.kind === "help")
      return setNote({ text: "Commands you can use:", help: command.commands });
    try {
      if (!room) throw new Error("not connected");
      if (command.kind === "poll") {
        await startPoll(channel, command.poll);
      } else if (command.kind === "slow") {
        await room.moderate("slow", { seconds: command.seconds });
      } else if (command.kind === "links") {
        await room.moderate("links", { hold: command.hold });
      } else if (command.kind === "followers") {
        await room.moderate("followers", { on: command.on, seconds: command.seconds });
      } else if (command.kind === "emoteonly") {
        await room.moderate("emoteonly", { on: command.on });
      } else if (command.kind === "raidmode") {
        await room.moderate("raidmode", { on: command.on });
      } else if (command.kind === "clear") {
        await room.moderate("clear", {});
      } else {
        const { method, name, seconds } = command;
        await room.moderate(method, {
          reason: command.reason,
          user_id: await userIdOf(name, lines, room),
          seconds,
        });
      }
      setNote({ text: done(command) });
    } catch (error) {
      setText((current) => current || sent);
      setNote({
        text: `Not done: ${(error as { message?: string }).message ?? error}`,
        error: true,
      });
    }
  }

  const completion = useCompletion({
    idPrefix,
    text,
    lines,
    viewer,
    emotes,
    moderator: rules.moderator,
    put,
  });
  const id = (name: string) => `${idPrefix}${name}`;
  return (
    <section className="chat-panel" aria-label="Chat">
      <p id={id("status")} role="status" className="chat-status">
        {status}
      </p>
      {held && room && <HeldQueue held={held} decide={(...args) => void room.decide(...args)} />}
      <ChatPrediction channel={channel} moderator={rules.moderator} />
      <MentionList mentions={mentions} jump={jump} />
      <ChatPoll key={channel} channel={channel} signedIn={canSend} revision={pollRevision} />
      <ChatGiveaway
        key={`giveaway-${channel}-${giveawayRevision}-${viewer}`}
        channel={channel}
        signedIn={canSend}
      />
      <ChatLog
        levelChannel={channel}
        levelRevision={levelRevision}
        id={id("log")}
        jump={jump}
        lines={lines}
        viewer={viewer}
        emotes={emotes}
        onReply={canSend && !rules.banned ? setReplyTo : undefined}
        onUser={card.open}
        onDelete={remove}
        onReport={report.open}
      >
        {card.dialog}
      </ChatLog>
      {chatRules.open && chatRules.rules && (
        <ChatRulesCard rules={chatRules.rules} close={chatRules.close} />
      )}
      {report.dialog}
      <p id={id("dropped")} className="chat-dropped" hidden={dropped === 0}>
        {dropped} messages not shown while chat was busy
      </p>
      {!viewer && (
        <p className="chat-signin">
          <a href="/account">Sign in or sign up</a> to chat
        </p>
      )}
      {roomRules(rules).map((rule) => (
        <p key={rule} className="chat-rule">
          {rule}
        </p>
      ))}
      {block && (
        <p id={id("blocked")} className="chat-blocked">
          {block.text}
        </p>
      )}
      {block?.follow && room && <FollowToChat room={room} channel={config.channel} />}
      {rules.warning && room && (
        <div className="chat-blocked" role="alert">
          Private warning: {rules.warning.reason}{" "}
          <button type="button" onClick={() => void room.acknowledge()}>
            Acknowledge warning
          </button>
        </div>
      )}
      {sendError && (
        <p id={id("error")} className="chat-error" role="alert">
          {sendError.text}
          {sendError.link && (
            <>
              {" "}
              <a href={sendError.link.href}>{sendError.link.label}</a>
            </>
          )}
        </p>
      )}
      {replyTo && <ReplyingTo line={replyTo} cancel={() => setReplyTo(null)} />}
      {viewer && <PointBalance channel={channel} />}
      <form id={id("send")} className="chat-send" onSubmit={send}>
        <input
          ref={box}
          id={id("text")}
          aria-label="Message"
          placeholder="Send a message"
          aria-describedby={id("count")}
          autoComplete="off"
          required
          disabled={!canSend || Boolean(rules.banned) || Boolean(rules.warning)}
          value={text}
          {...completion.input}
          onFocus={chatRules.ask}
          onChange={(event) => {
            setText(event.target.value);
            completion.typed(event.target);
          }}
          onKeyDown={(event) => {
            if (completion.key(event)) return;
            if (event.key === "Escape") {
              setReplyTo(null);
              setNote(null);
            }
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            const key = event.key === "ArrowUp" ? "up" : "down";
            const place = step(loadSent(session()), recall.current, text, key);
            if (!place) return;
            event.preventDefault();
            recall.current = place.at;
            setText(place.text);
          }}
        />
        <ChatPicker
          idPrefix={idPrefix}
          emotes={emotes}
          disabled={!canSend || Boolean(rules.banned) || Boolean(rules.warning)}
          box={box}
          insert={(piece, spacing) =>
            put(
              box.current?.selectionStart ?? text.length,
              box.current?.selectionEnd ?? text.length,
              piece,
              spacing,
            )
          }
        />
        {completion.list}
        <button className="btn fill" type="submit" disabled={!canSend || Boolean(block) || tooLong}>
          Send
        </button>
      </form>
      <p
        id={id("count")}
        className={tooLong ? "chat-count over" : "chat-count"}
        hidden={!canSend || chars === 0}
      >
        {chars}/{MAX_CHARS}
      </p>
      {note && <CommandNote channel={channel} id={id("note")} note={note} />}
    </section>
  );
}

const noUpdates = () => () => {};

/** What a slash command said: that it was done, why not, or the list of commands. */
interface Note {
  text: string;
  error?: boolean;
  help?: readonly Command[];
}

function CommandNote({ id, note, channel }: { id: string; note: Note; channel: string }) {
  return (
    <div
      id={id}
      className={note.error ? "chat-command-note chat-error" : "chat-command-note"}
      aria-live="polite"
    >
      <p>{note.text}</p>
      {note.help && (
        <ul aria-label="Commands">
          {note.help.map((command) => (
            <li key={command.name}>
              <code>
                /{command.name}
                {command.args && ` ${command.args}`}
              </code>{" "}
              {command.help}
              {command.name === "poll" && (
                <a href={`/desk?channel=${encodeURIComponent(channel)}`}> Open poll desk</a>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The account of the user called `name`, in any letter case: from the log, or else from their
 * latest messages in the channel. A name not seen there cannot be acted on.
 */
async function userIdOf(name: string, lines: readonly ChatLine[], room: ChatRoom): Promise<string> {
  const key = name.toLowerCase();
  const line = lines.findLast((other) => other.user.toLowerCase() === key);
  if (line) return line.userId;
  const card = await room.lookup({ name });
  if (card.user_id) return card.user_id;
  throw new Error(`no one called ${name} has chatted here lately`);
}

/** What a command did, said when the service accepts it. */
function done(command: Exclude<Parsed, { kind: "error" | "help" }>): string {
  if (command.kind === "poll") return "Poll started.";
  if (command.kind === "slow") {
    return command.seconds
      ? `Slow mode is on: one message every ${formatWait(command.seconds * 1000)}.`
      : "Slow mode is off.";
  }
  if (command.kind === "links") {
    return command.hold ? "Messages with links now wait for review." : "Links are no longer held.";
  }
  if (command.kind === "emoteonly") {
    return command.on
      ? "Emote-only chat is on: messages may hold only emotes and emoji."
      : "Emote-only chat is off.";
  }
  if (command.kind === "followers") {
    if (!command.on) return "Followers-only chat is off.";
    return command.seconds
      ? `Followers-only chat is on: only those who have followed for ${followerLabel(command.seconds)} can chat.`
      : "Followers-only chat is on: only followers can chat.";
  }
  if (command.kind === "raidmode") return command.on ? "Raid mode is on." : "Raid mode is off.";
  if (command.kind === "clear") return "Chat is cleared for everyone.";
  if (command.method === "warn") return `Warned ${command.name}.`;
  if (command.method === "timeout") {
    return `Timed out ${command.name} for ${formatWait((command.seconds ?? 0) * 1000)}.`;
  }
  return command.method === "ban" ? `Banned ${command.name}.` : `Unbanned ${command.name}.`;
}

/** Moderators' list of messages waiting for review, folded behind its count. */
function HeldQueue({
  held,
  decide,
}: {
  held: readonly Held[];
  decide: (id: string, decision: "approve" | "reject") => void;
}) {
  return (
    <details className="chat-held">
      <summary>
        Held for review <span className="chat-held-count">{held.length}</span>
      </summary>
      {held.length === 0 && <p className="chat-held-empty">Nothing is waiting.</p>}
      <ul aria-label="Held for review">
        {held.map((message) => (
          <li key={message.id} data-id={message.id}>
            <p>
              <span className="chat-user">{message.user}</span>: {message.text}{" "}
              <span className="chat-held-reason">
                ({message.reason === "link" ? "link" : "flagged"})
              </span>
            </p>
            <span className="chat-held-actions">
              <button type="button" className="btn" onClick={() => decide(message.id, "approve")}>
                Approve
              </button>
              <button type="button" className="btn" onClick={() => decide(message.id, "reject")}>
                Reject
              </button>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** sessionStorage, or nothing where the browser refuses it. */
function session(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

/** The send box's text, kept as the channel's draft until it is sent. */
function useDraft(
  channel: string,
): [string, (text: string | ((current: string) => string)) => void] {
  const [draft, setDraft] = useState(() => ({ channel, text: loadDraft(session(), channel) }));
  // Another channel brings back its own draft.
  const current =
    draft.channel === channel ? draft : { channel, text: loadDraft(session(), channel) };
  if (current !== draft) setDraft(current);
  const setText = (next: string | ((text: string) => string)) => {
    setDraft((previous) => {
      const text = typeof next === "function" ? next(previous.text) : next;
      saveDraft(session(), previous.channel, text);
      return { channel: previous.channel, text };
    });
  };
  return [current.text, setText];
}

/**
 * Follow, shown while followers-only chat stops a viewer who does not follow. Following, here or
 * on the page's other Follow button, lets them chat; the service checks again when they send.
 */
function FollowToChat({ room, channel }: { room: ChatRoom; channel: string }) {
  const broadcast = channel.replace(/^chat:/, "");
  const [follows] = useFollows();
  const following = follows.status === "ready" && isFollowing(follows.channels, broadcast);
  // Only a new follow counts: the page's list can be older than the service's answer.
  const before = useRef(following);
  useEffect(() => {
    if (following && !before.current) room.followed();
    before.current = following;
  }, [following, room]);
  return (
    <div className="chat-follow">
      <FollowButton channel={{ name: channelOf(broadcast), broadcast }} />
    </div>
  );
}

/** The time now, ticking every quarter second while a wait to send runs. */
function useClock(rules: RoomRules): number {
  const [now, setNow] = useState(Date.now);
  const until = Math.max(rules.timeoutUntil, rules.nextSendAt, followersOpenAt(rules));
  useEffect(() => {
    setNow(Date.now());
    if (until <= Date.now()) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [until]);
  return now;
}

/** One room per channel and session, made on mount and stopped on unmount (StrictMode does both twice). */
function useRoom({ gatewayUrl, channel }: ChatConfig): ChatRoom | null {
  const [room, setRoom] = useState<ChatRoom | null>(null);
  // A sign-in or sign-out in the sign-in dialog makes a new room, which joins with the new session.
  const [session, setSession] = useState(0);
  useEffect(() => {
    const again = () => setSession((n) => n + 1);
    window.addEventListener(sessionChanged, again);
    return () => window.removeEventListener(sessionChanged, again);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `session` only asks for a new room.
  useEffect(() => {
    const current = new ChatRoom({ gatewayUrl, channel });
    setRoom(current);
    void current.start();
    return () => current.stop();
  }, [gatewayUrl, channel, session]);
  return room;
}
