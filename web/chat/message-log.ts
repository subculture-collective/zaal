import { GAP_TEXT, missedSome } from "./gaps.ts";
import type { Identity } from "./identity.ts";
import { DELETED_KEPT, RecentIds, SEEN_KEPT } from "./ids.ts";
import { type Reply, unquote } from "./replies.ts";

export interface Message extends Identity {
  id: string;
  user_id: string;
  user: string;
  text: string;
  received_at_ms: number;
  /** Held for review; only the sender gets it so marked. */
  pending?: boolean;
  reply?: Reply;
}

/** A message on screen. */
export interface ChatLine extends Identity {
  id: string;
  /** The sender's account. */
  userId: string;
  user: string;
  text: string;
  /** The server's receive time, in Unix milliseconds; lines are in this order. */
  receivedAtMs: number;
  /**
   * Beside a recording: where in the video the message falls, in milliseconds from its start,
   * which the row shows in place of the clock time. Absent from live chat.
   */
  videoMs?: number;
  /** Where the line came in the order shown, for alternating backgrounds. */
  ordinal: number;
  /** The sender's own message, waiting for a moderator. */
  pending: boolean;
  /** The message this one answers. */
  reply?: Reply;
  /**
   * Not a message: it marks where a reconnect missed messages, and `text` says so. It has no
   * sender, and sits just before the first message history gave after the reconnect.
   */
  gap?: boolean;
  /**
   * A moderator deleted it while it was on screen. Moderators keep its text, to see what was
   * deleted; for everyone else it is empty.
   */
  deleted?: boolean;
  /** Not a message but the chat's own word, such as that chat was cleared; it has no sender. */
  notice?: boolean;
}

/** How many lines are kept; older ones are dropped. */
const MAX_LINES = 5000;

export function emptyLog() {
  return {
    lines: [] as readonly ChatLine[],
    seen: new RecentIds(SEEN_KEPT),
    deleted: new RecentIds(DELETED_KEPT),
    pending: new Set<string>(),
    cleared: new Map<string, number>(),
    clearedAt: 0,
    ordinal: 0,
    gaps: 0,
    lastSeenMs: 0,
    dropped: 0,
  };
}
type Log = ReturnType<typeof emptyLog>;
export type LogEvent =
  | { type: "reconnect" }
  | {
      type: "history";
      data: { messages: Message[]; deleted: string[]; pending: Message[]; cleared_ms?: number };
    }
  | { type: "batch"; messages: Message[]; dropped: number }
  | { type: "sent"; message: Message }
  | { type: "delete" | "reject"; id: string }
  | { type: "clearUser"; userId: string; atMs: number }
  | { type: "clear"; atMs: number; by: string };

/** Apply one delivery to a private draft so earlier snapshots remain usable. */
export function reduceLog(previous: Log, event: LogEvent, moderator: boolean): Log {
  const log = { ...previous };
  switch (event.type) {
    case "reconnect":
      log.lastSeenMs = log.lines.findLast((line) => !line.pending && !line.gap)?.receivedAtMs ?? 0;
      break;
    case "history": {
      const { messages, deleted, pending, cleared_ms } = event.data;
      if (cleared_ms) clearAll(cleared_ms);
      const oldest = messages[0]?.received_at_ms;
      if (
        oldest !== undefined &&
        missedSome(log.lastSeenMs, oldest, messages.length + deleted.length)
      )
        showGap(oldest);
      for (const id of deleted) remove(id);
      for (const message of messages) receive(message);
      for (const message of pending) receive(message);
      break;
    }
    case "batch":
      for (const message of event.messages) receive(message);
      log.dropped += event.dropped;
      break;
    case "sent":
      receive(event.message);
      break;
    case "delete":
    case "reject":
      remove(event.id, event.type === "delete");
      break;
    case "clearUser":
      log.cleared = new Map(previous.cleared);
      clear(event.userId, event.atMs);
      break;
    case "clear":
      clearAll(event.atMs, event.by);
      break;
  }
  return log;

  function remember(key: "seen" | "deleted", id: string) {
    if (log[key] === previous[key]) {
      log[key] = new RecentIds(key === "seen" ? SEEN_KEPT : DELETED_KEPT);
      for (const old of previous[key]) log[key].add(old);
    }
    log[key].add(id);
  }
  function pendingIds() {
    if (log.pending === previous.pending) log.pending = new Set(previous.pending);
    return log.pending;
  }
  /** Takes a message once, whether it came live or from history. */
  function receive(message: Message): void {
    if (log.seen.has(message.id) || log.deleted.has(message.id)) return;
    if (isCleared(message)) return;
    if (message.pending) {
      if (!log.pending.has(message.id)) show(message);
      pendingIds().add(message.id);
      return;
    }
    // Approved: the sender's marked copy gives way to the real message.
    if (pendingIds().delete(message.id)) drop(message.id);
    remember("seen", message.id);
    show(message);
  }

  /**
   * Removes a deleted or rejected message. A deleted one that is on screen, and was not just
   * held for review, stays as a placeholder, so that the log does not shift under the viewer.
   */
  function remove(id: string, keepPlaceholder = false): void {
    remember("deleted", id);
    pendingIds().delete(id);
    const line = log.lines.find((other) => other.id === id);
    if (keepPlaceholder && line && !line.pending) {
      const gone = placeholder(line);
      log.lines = log.lines.map((other) => (other === line ? gone : other));
    } else {
      drop(id);
    }
    const lines = unquote(log.lines, log.deleted);
    if (lines !== log.lines) log.lines = lines;
  }

  /**
   * Removes the messages a user sent up to `atMs`, in the service's time, as a deletion does:
   * the ones on screen stay as placeholders, and later arrivals from before then are dropped.
   */
  function clear(userId: string, atMs: number): void {
    log.cleared.set(userId, Math.max(atMs, log.cleared.get(userId) ?? 0));
    let changed = false;
    const lines: ChatLine[] = [];
    for (const line of log.lines) {
      if (line.userId !== userId || line.receivedAtMs > atMs || line.deleted) {
        lines.push(line);
        continue;
      }
      changed = true;
      remember("deleted", line.id);
      pendingIds().delete(line.id);
      if (!line.pending) lines.push(placeholder(line));
    }
    if (changed) log.lines = unquote(lines, log.deleted);
  }

  /**
   * Removes every message received up to `atMs`, in the service's time, when a moderator clears
   * chat, and says so in their place. `by` names the moderator, for moderators; it is undefined
   * when history reports a clear this viewer missed, which is said only if lines went.
   */
  function clearAll(atMs: number, by?: string): void {
    if (atMs <= log.clearedAt) return;
    log.clearedAt = atMs;
    const lines = log.lines.filter((line) => line.receivedAtMs > atMs);
    if (by === undefined && lines.length === log.lines.length) return;
    const who = by && moderator ? by : "a moderator";
    const notice: ChatLine = {
      id: `clear-${atMs}`,
      userId: "",
      user: "",
      text: `Chat was cleared by ${who}`,
      color: "",
      badges: [],
      receivedAtMs: atMs,
      ordinal: log.ordinal++,
      pending: false,
      notice: true,
    };
    log.lines = [notice, ...lines];
  }

  function isCleared(message: Message): boolean {
    return (
      message.received_at_ms <= log.clearedAt ||
      message.received_at_ms <= (log.cleared.get(message.user_id) ?? 0)
    );
  }

  /** A deleted line as this viewer sees it: moderators keep its text, to see what was deleted. */
  function placeholder(line: ChatLine): ChatLine {
    return moderator
      ? { ...line, deleted: true }
      : { ...line, deleted: true, text: "", reply: undefined };
  }

  function drop(id: string): void {
    if (log.lines.some((line) => line.id === id)) {
      log.lines = log.lines.filter((line) => line.id !== id);
    }
  }

  /** Marks that messages received before `beforeMs`, and after those on screen, were missed. */
  function showGap(beforeMs: number): void {
    const gap: ChatLine = {
      id: `gap-${log.gaps++}`,
      userId: "",
      user: "",
      text: GAP_TEXT,
      color: "",
      badges: [],
      // Half a millisecond early, so the first message from history comes after it.
      receivedAtMs: beforeMs - 0.5,
      ordinal: log.ordinal++,
      pending: false,
      gap: true,
    };
    place(gap);
  }

  /** Adds a message in server receive order. */
  function show(message: Message): void {
    const line: ChatLine = {
      id: message.id,
      userId: message.user_id,
      user: message.user,
      text: message.text,
      color: message.color,
      badges: message.badges,
      ...(message.rule_id ? { rule_id: message.rule_id } : {}),
      receivedAtMs: message.received_at_ms,
      ordinal: log.ordinal++,
      pending: Boolean(message.pending),
      reply: message.reply,
    };
    // The message it answers may have been deleted while this one was on its way.
    place(unquote([line], log.deleted)[0]);
  }

  /** Puts a line in receive order, dropping the oldest past `MAX_LINES`. */
  function place(line: ChatLine): void {
    const lines = [...log.lines];
    const later = lines.findIndex((other) => other.receivedAtMs > line.receivedAtMs);
    lines.splice(later === -1 ? lines.length : later, 0, line);
    if (lines.length > MAX_LINES) lines.shift();
    log.lines = lines;
  }
}
