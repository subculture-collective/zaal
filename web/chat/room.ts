// A stream's chat channel, without any page: joining, history, moderators' deletions and
// sending. Messages show as they arrive. The React chat panel and the watch page render its
// state. The messages and calls are described in deploy/chat/README.md, and the live and
// replay views in README.md.
import type { Centrifuge, Subscription } from "centrifuge";
import { guestSession, openSession } from "../src/chat-session.ts";
import type { ChatConfig } from "../src/config.ts";
import { type Action, type Held, QUEUE_POLL_MS, type UserHistory } from "../src/moderation.ts";
import { type Card, type CardTarget, lookupCard } from "./card.ts";
import { GAP_TEXT, missedSome } from "./gaps.ts";
import type { Identity } from "./identity.ts";
import { DELETED_KEPT, RecentIds, SEEN_KEPT } from "./ids.ts";
import { type Reply, unquote } from "./replies.ts";

interface Message extends Identity {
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

/** The room's rules as this viewer meets them. Deadlines are in local `Date.now()` time. */
export interface RoomRules {
  /** Slow mode's interval; 0 is off. */
  slowSeconds: number;
  /** Messages with links wait for a moderator. */
  holdLinks: boolean;
  /** Moderators skip slow mode. */
  moderator: boolean;
  banned: boolean;
  /** When this viewer's time-out ends; 0 is none. */
  timeoutUntil: number;
  /** When slow mode lets this viewer send again; 0 is now. */
  nextSendAt: number;
  /** Only followers can chat. */
  followersOnly: boolean;
  /** While followers-only chat is on, how long a viewer must have followed; 0 is any follower. */
  followersSeconds: number;
  /**
   * False while followers-only chat stops this viewer for not following. The streamer,
   * moderators and admins count as following.
   */
  following: boolean;
  /** When this viewer followed, if followers-only chat asks how long; 0 when unknown or exempt. */
  followedAt: number;
  /** Messages may hold only the channel's emotes and emoji. */
  emoteOnly: boolean;
}

/** Why the last message was not sent. */
export interface SendError {
  /** The chat service's refusal code, as in deploy/chat/README.md; 0 when it gave none. */
  code: number;
  text: string;
}

export interface ChatState {
  status: string;
  lines: readonly ChatLine[];
  /** How many messages a busy channel's batches left out. */
  dropped: number;
  /** Signed in, so this viewer can send. */
  canSend: boolean;
  /** The signed-in account's name; null for a guest. */
  viewer: string | null;
  room: RoomRules;
  /**
   * Why the last message was not sent; null after a message goes through, and when the send box
   * already says why (followers-only chat, for a viewer who does not follow).
   */
  sendError: SendError | null;
  /** Messages waiting for review, oldest first; null unless this viewer moderates. */
  held: readonly Held[] | null;
}

interface RoomReply {
  slow_seconds: number;
  hold_links: boolean;
  user_id: string;
  moderator: boolean;
  banned: boolean;
  timeout_ms: number;
  slow_wait_ms: number;
  followers_only: boolean;
  followers_seconds: number;
  following: boolean;
  followed_ms: number;
  emote_only: boolean;
}

export const openRoom: RoomRules = {
  slowSeconds: 0,
  holdLinks: false,
  moderator: false,
  banned: false,
  timeoutUntil: 0,
  nextSendAt: 0,
  followersOnly: false,
  followersSeconds: 0,
  following: true,
  followedAt: 0,
  emoteOnly: false,
};

export const initialChat: ChatState = {
  status: "connecting",
  lines: [],
  dropped: 0,
  canSend: false,
  viewer: null,
  room: openRoom,
  sendError: null,
  held: null,
};

interface ModeratorEvent {
  type: string;
  user_id?: string;
  until_ms?: number;
  at_ms?: number;
  slow_seconds?: number;
  hold_links?: boolean;
  followers_only?: boolean;
  followers_seconds?: number;
  emote_only?: boolean;
  /** Who cleared chat, shown to moderators only. */
  by?: string;
}

/**
 * What to tell a viewer whose message the chat service refused, by its code in
 * deploy/chat/README.md. The service's own words say how long to wait.
 */
export function describeRefusal(code: number, message: string): SendError {
  const sentence = message.charAt(0).toUpperCase() + message.slice(1);
  switch (code) {
    case 401:
      return { code, text: "Sign in to send messages." };
    case 422:
      return {
        code,
        text: "Not sent: your message contains a blocked word. Edit it and try again.",
      };
    case 415:
    case 423:
    case 424:
    case 425: // banned
    case 426: // timed out
    case 427: // follow required
    case 428: // followed too recently
    case 429:
      return { code, text: `${sentence}.` };
    default:
      return { code, text: `Not sent: ${message}` };
  }
}

export function refusedSend(room: RoomRules, code: number, message: string) {
  // Only legacy servers share a code between two reasons.
  if (code === 425 || (code === 423 && /banned/.test(message))) {
    room = { ...room, banned: true };
  }
  if (code === 427 || (code === 424 && /follow the channel/.test(message))) {
    // The composer shows the Follow button and explains the refusal.
    return { room: { ...room, followersOnly: true, following: false }, sendError: null };
  }
  return { room, sendError: describeRefusal(code, message) };
}

/** How many lines are kept; older ones are dropped. */
const MAX_LINES = 5000;

/** One viewer's place in a channel. Each message shows as soon as it arrives. */
export class ChatRoom {
  #state: ChatState = initialChat;
  // This viewer's account, to tell which live time-outs and bans are theirs.
  #userId = "";
  readonly #listeners = new Set<() => void>();
  // Each keeps only the newest ids (see ids.ts), as an overlay can stay open for days.
  readonly #seen = new RecentIds(SEEN_KEPT);
  // Remembered, as a deletion can arrive before the history that still holds the message.
  readonly #deleted = new RecentIds(DELETED_KEPT);
  // When each timed-out or banned user's earlier messages were cleared, in the service's time:
  // their messages from before then go, even ones still on their way.
  readonly #cleared = new Map<string, number>();
  // When a moderator last cleared chat, in the service's time; messages from before then go.
  #clearedAt = 0;
  // The sender's own messages that wait for a moderator, shown at once and marked.
  readonly #pending = new Set<string>();
  #ordinal = 0;
  #gaps = 0;
  // When the newest message on screen was received as the connection dropped, so that the
  // history read after a reconnect can tell whether it reaches back that far.
  #lastSeenMs = 0;
  #client: Centrifuge | undefined;
  #sub: Subscription | undefined;
  // Reads the review queue again, as viewers are not told a message was held.
  #heldTimer: ReturnType<typeof setInterval> | undefined;
  #stopped = false;

  readonly config: ChatConfig;
  // A guest never asks for a token, even where a login cookie exists (the overlay).
  readonly #guest: boolean;

  constructor(config: ChatConfig, { guest = false } = {}) {
    this.config = config;
    this.#guest = guest;
  }

  getState = (): ChatState => this.#state;

  /** Reads a user's card: their latest messages in this channel. */
  lookup = (target: CardTarget): Promise<Card> => {
    const client = this.#client;
    if (!client) return Promise.reject(new Error("not connected"));
    return lookupCard((method, data) => client.rpc(method, data), this.config.channel, target);
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Joins the channel. A signed-in account sends; a guest only reads. */
  async start(): Promise<void> {
    const { gatewayUrl, channel } = this.config;
    const { client, name } = this.#guest ? guestSession(gatewayUrl) : await openSession(gatewayUrl);
    if (this.#stopped) return;
    this.#client = client;
    const sub = client.newSubscription(channel);
    this.#sub = sub;
    this.#set({ canSend: Boolean(name), viewer: name });

    const report = (what: string) => (event: { error: { message: string } }) => {
      this.#set({ status: `${what}: ${event.error.message}` });
    };
    client.on("disconnected", (event) => this.#set({ status: `disconnected: ${event.reason}` }));
    client.on("error", report("connection error"));
    sub.on("error", report("channel error"));
    sub.on("subscribing", () => {
      this.#lastSeenMs =
        this.#state.lines.findLast((line) => !line.pending && !line.gap)?.receivedAtMs ?? 0;
      this.#set({ status: "connecting" });
    });
    // A publication is a batch of messages or a moderator's action. A busy channel's batches
    // are samples; `dropped` counts what they left out.
    sub.on("publication", ({ data }) => {
      if (data.type === "delete" || data.type === "reject")
        this.#remove(data.id, data.type === "delete");
      if (data.type !== "batch") {
        this.#moderated(data);
        if (data.type === "approve" || data.type === "reject" || data.type === "delete") {
          void this.#readHeld();
        }
        return;
      }
      for (const message of data.messages as Message[]) this.#receive(message);
      this.#set({ dropped: this.#state.dropped + data.dropped });
    });
    // History is read after subscribing, so no message can fall between the two. This runs
    // again after a reconnect and fills the gap.
    sub.on("subscribed", async () => {
      try {
        const { data } = await client.rpc("chat:history", { channel });
        // A clear this viewer missed while away.
        if (data.cleared_ms) this.#clearAll(data.cleared_ms as number);
        const messages = data.messages as Message[];
        const deleted = data.deleted as string[];
        const oldest = messages[0]?.received_at_ms;
        if (missedSome(this.#lastSeenMs, oldest, messages.length + deleted.length)) {
          this.#showGap(oldest);
        }
        for (const id of deleted) this.#remove(id);
        for (const message of messages) this.#receive(message);
        // The sender's own held messages; any approved meanwhile came in above.
        for (const message of data.pending as Message[]) this.#receive(message);
        this.#joinedRoom(data.room as RoomReply);
        this.#set({
          status: name ? `joined ${channel} as ${name}` : `reading ${channel}; sign in to send`,
        });
      } catch (error) {
        this.#set({ status: `history failed: ${(error as { message: string }).message}` });
      }
    });
    sub.subscribe();
    client.connect();
  }

  /** Leaves the channel; the room cannot be started again. */
  stop(): void {
    this.#stopped = true;
    clearInterval(this.#heldTimer);
    this.#sub?.removeAllListeners();
    this.#client?.removeAllListeners();
    this.#client?.disconnect();
  }

  /**
   * Sends a message, answering the one with the ID `replyTo` if given; on failure
   * `sendError` says why and the promise rejects.
   */
  async send(text: string, replyTo?: string): Promise<void> {
    const client = this.#client;
    if (!client) throw new Error("not connected");
    try {
      // Taken from the reply, as a busy channel's batch may leave it out.
      const message = { channel: this.config.channel, text, reply_to: replyTo };
      this.#receive((await client.rpc("chat:send", message)).data);
      const { room } = this.#state;
      const nextSendAt =
        room.slowSeconds > 0 && !room.moderator ? Date.now() + room.slowSeconds * 1000 : 0;
      this.#set({ sendError: null, room: { ...room, nextSendAt } });
    } catch (error) {
      const refusal = error as { code?: number; message?: string };
      this.#set(refusedSend(this.#state.room, refusal.code ?? 0, refusal.message ?? String(error)));
      throw error;
    }
  }

  /**
   * Deletes a message, times out, bans or unbans a user, or sets slow mode, link holding or
   * followers-only chat in this channel, for moderators; the service refuses anyone else. On
   * failure the status line says why and the promise rejects.
   */
  async moderate(
    method:
      | "delete"
      | "timeout"
      | "ban"
      | "unban"
      | "slow"
      | "links"
      | "followers"
      | "emoteonly"
      | "clear",
    args: { id?: string; user_id?: string; seconds?: number; hold?: boolean; on?: boolean },
  ): Promise<void> {
    const client = this.#client;
    if (!client) throw new Error("not connected");
    try {
      await client.rpc(`chat:${method}`, { channel: this.config.channel, ...args });
    } catch (error) {
      this.#set({ status: `${method} failed: ${(error as { message: string }).message}` });
      throw error;
    }
  }

  /** Records that this viewer just followed the channel, so followers-only chat lets them in. */
  followed(): void {
    const { room } = this.#state;
    if (room.following) return;
    this.#set({ room: { ...room, following: true, followedAt: Date.now() }, sendError: null });
  }

  /** The actions taken against a user, newest first, for moderators. */
  async userActions(userId: string): Promise<Action[]> {
    const client = this.#client;
    if (!client) throw new Error("not connected");
    const { data } = await client.rpc("chat:user", { user_id: userId });
    return (data as UserHistory).actions;
  }

  /** Approves or rejects a held message, for moderators. */
  async decide(id: string, decision: "approve" | "reject"): Promise<void> {
    const client = this.#client;
    if (!client) return;
    try {
      await client.rpc(`chat:${decision}`, { channel: this.config.channel, id });
    } catch (error) {
      this.#set({ status: `${decision} failed: ${(error as { message: string }).message}` });
    }
    await this.#readHeld();
  }

  /** Reads the review queue while this viewer moderates. */
  async #readHeld(): Promise<void> {
    const client = this.#client;
    if (!client || !this.#state.room.moderator) return;
    try {
      const { data } = await client.rpc("chat:pending", { channel: this.config.channel });
      if (!this.#stopped) this.#set({ held: data.messages as Held[] });
    } catch (error) {
      this.#set({ status: `review queue failed: ${(error as { message: string }).message}` });
    }
  }

  /** Takes the room's rules from a history reply. */
  #joinedRoom(reply: RoomReply): void {
    this.#userId = reply.user_id;
    const now = Date.now();
    this.#set({
      room: {
        slowSeconds: reply.slow_seconds,
        holdLinks: reply.hold_links,
        moderator: reply.moderator,
        banned: reply.banned,
        timeoutUntil: reply.timeout_ms > 0 ? now + reply.timeout_ms : 0,
        nextSendAt: reply.slow_wait_ms > 0 ? now + reply.slow_wait_ms : 0,
        followersOnly: reply.followers_only,
        followersSeconds: reply.followers_seconds,
        following: reply.following,
        followedAt: reply.followed_ms > 0 ? now - reply.followed_ms : 0,
        emoteOnly: reply.emote_only,
      },
    });
    clearInterval(this.#heldTimer);
    if (reply.moderator) {
      void this.#readHeld();
      this.#heldTimer = setInterval(() => void this.#readHeld(), QUEUE_POLL_MS);
    }
  }

  /** Applies a moderator's action: clears a user's messages, or changes what this viewer can send. */
  #moderated(event: ModeratorEvent): void {
    if ((event.type === "timeout" || event.type === "ban") && event.user_id && event.at_ms) {
      this.#clear(event.user_id, event.at_ms);
    }
    if (event.type === "clear" && event.at_ms) this.#clearAll(event.at_ms, event.by ?? "");
    const room = { ...this.#state.room };
    if (event.type === "slow") {
      room.slowSeconds = event.slow_seconds ?? 0;
      if (!room.slowSeconds) room.nextSendAt = 0;
    } else if (event.type === "links") {
      room.holdLinks = Boolean(event.hold_links);
    } else if (event.type === "followers") {
      // Whether this viewer follows is not known until they join again or send; until then
      // they count as following.
      room.followersOnly = Boolean(event.followers_only);
      room.followersSeconds = event.followers_seconds ?? 0;
      if (!room.followersOnly) room.following = true;
    } else if (event.type === "emoteonly") {
      room.emoteOnly = Boolean(event.emote_only);
    } else if (this.#userId && event.user_id === this.#userId) {
      if (event.type === "ban") room.banned = true;
      if (event.type === "unban") Object.assign(room, { banned: false, timeoutUntil: 0 });
      // The service's clock may differ from this one, so only the length counts.
      if (event.type === "timeout" && event.until_ms && event.at_ms) {
        room.timeoutUntil = Date.now() + (event.until_ms - event.at_ms);
      }
    } else {
      return;
    }
    this.#set({ room });
  }

  #set(change: Partial<ChatState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** Takes a message once, whether it came live or from history. */
  #receive(message: Message): void {
    if (this.#seen.has(message.id) || this.#deleted.has(message.id)) return;
    if (this.#isCleared(message)) return;
    if (message.pending) {
      if (!this.#pending.has(message.id)) this.#show(message);
      this.#pending.add(message.id);
      return;
    }
    // Approved: the sender's marked copy gives way to the real message.
    if (this.#pending.delete(message.id)) this.#drop(message.id);
    this.#seen.add(message.id);
    this.#show(message);
  }

  /**
   * Removes a deleted or rejected message. A deleted one that is on screen, and was not just
   * held for review, stays as a placeholder, so that the log does not shift under the viewer.
   */
  #remove(id: string, placeholder = false): void {
    this.#deleted.add(id);
    this.#pending.delete(id);
    const line = this.#state.lines.find((other) => other.id === id);
    if (placeholder && line && !line.pending) {
      const gone = this.#placeholder(line);
      this.#set({ lines: this.#state.lines.map((other) => (other === line ? gone : other)) });
    } else {
      this.#drop(id);
    }
    const lines = unquote(this.#state.lines, this.#deleted);
    if (lines !== this.#state.lines) this.#set({ lines });
  }

  /**
   * Removes the messages a user sent up to `atMs`, in the service's time, as a deletion does:
   * the ones on screen stay as placeholders, and later arrivals from before then are dropped.
   */
  #clear(userId: string, atMs: number): void {
    this.#cleared.set(userId, Math.max(atMs, this.#cleared.get(userId) ?? 0));
    let changed = false;
    const lines: ChatLine[] = [];
    for (const line of this.#state.lines) {
      if (line.userId !== userId || line.receivedAtMs > atMs || line.deleted) {
        lines.push(line);
        continue;
      }
      changed = true;
      this.#deleted.add(line.id);
      this.#pending.delete(line.id);
      if (!line.pending) lines.push(this.#placeholder(line));
    }
    if (changed) this.#set({ lines: unquote(lines, this.#deleted) });
  }

  /**
   * Removes every message received up to `atMs`, in the service's time, when a moderator clears
   * chat, and says so in their place. `by` names the moderator, for moderators; it is undefined
   * when history reports a clear this viewer missed, which is said only if lines went.
   */
  #clearAll(atMs: number, by?: string): void {
    if (atMs <= this.#clearedAt) return;
    this.#clearedAt = atMs;
    const lines = this.#state.lines.filter((line) => line.receivedAtMs > atMs);
    if (by === undefined && lines.length === this.#state.lines.length) return;
    const who = by && this.#state.room.moderator ? by : "a moderator";
    const notice: ChatLine = {
      id: `clear-${atMs}`,
      userId: "",
      user: "",
      text: `Chat was cleared by ${who}`,
      color: "",
      badges: [],
      receivedAtMs: atMs,
      ordinal: this.#ordinal++,
      pending: false,
      notice: true,
    };
    this.#set({ lines: [notice, ...lines] });
  }

  #isCleared(message: Message): boolean {
    return (
      message.received_at_ms <= this.#clearedAt ||
      message.received_at_ms <= (this.#cleared.get(message.user_id) ?? 0)
    );
  }

  /** A deleted line as this viewer sees it: moderators keep its text, to see what was deleted. */
  #placeholder(line: ChatLine): ChatLine {
    return this.#state.room.moderator
      ? { ...line, deleted: true }
      : { ...line, deleted: true, text: "", reply: undefined };
  }

  #drop(id: string): void {
    if (this.#state.lines.some((line) => line.id === id)) {
      this.#set({ lines: this.#state.lines.filter((line) => line.id !== id) });
    }
  }

  /** Marks that messages received before `beforeMs`, and after those on screen, were missed. */
  #showGap(beforeMs: number): void {
    const gap: ChatLine = {
      id: `gap-${this.#gaps++}`,
      userId: "",
      user: "",
      text: GAP_TEXT,
      color: "",
      badges: [],
      // Half a millisecond early, so the first message from history comes after it.
      receivedAtMs: beforeMs - 0.5,
      ordinal: this.#ordinal++,
      pending: false,
      gap: true,
    };
    this.#place(gap);
  }

  /** Adds a message in server receive order. */
  #show(message: Message): void {
    const line: ChatLine = {
      id: message.id,
      userId: message.user_id,
      user: message.user,
      text: message.text,
      color: message.color,
      badges: message.badges,
      receivedAtMs: message.received_at_ms,
      ordinal: this.#ordinal++,
      pending: Boolean(message.pending),
      reply: message.reply,
    };
    // The message it answers may have been deleted while this one was on its way.
    this.#place(unquote([line], this.#deleted)[0]);
  }

  /** Puts a line in receive order, dropping the oldest past `MAX_LINES`. */
  #place(line: ChatLine): void {
    const lines = [...this.#state.lines];
    const later = lines.findIndex((other) => other.receivedAtMs > line.receivedAtMs);
    lines.splice(later === -1 ? lines.length : later, 0, line);
    if (lines.length > MAX_LINES) lines.shift();
    this.#set({ lines });
  }
}
