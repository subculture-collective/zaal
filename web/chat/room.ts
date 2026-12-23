// A stream's chat channel, without any page: joining, history, moderators' deletions and
// sending. Messages show as they arrive. The React chat panel and the watch page render its
// state. The messages and calls are described in deploy/chat/README.md, and the live and
// replay views in README.md.
import type { Centrifuge, Subscription } from "centrifuge";
import { askAgainAfter, guestSession, openSession } from "../src/chat-session.ts";
import type { ChatConfig } from "../src/config.ts";
import { type Action, type Held, QUEUE_POLL_MS } from "../src/moderation.ts";
import { type Card, type CardTarget, lookupCard } from "./card.ts";
import { type ChatLine, emptyLog, type LogEvent, reduceLog } from "./message-log.ts";
import { modsChannel } from "./modes.ts";

export type { ChatLine } from "./message-log.ts";
/** The room's rules as this viewer meets them. Deadlines are in local `Date.now()` time. */
export interface RoomRules {
  warning?: { id: string; reason: string };
  /** Slow mode's interval; 0 is off. */
  slowSeconds: number;
  /** Messages with links wait for a moderator. */
  holdLinks: boolean;
  /** Moderators skip slow mode. */
  moderator: boolean;
  /** The streamer made this viewer a VIP, who skips slow mode, link holding and followers-only. */
  vip: boolean;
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
  /** How long viewers' messages wait before others see them; 0 is off. Moderators do not wait. */
  delaySeconds: number;
}

/** Why the last message was not sent. */
export interface SendError {
  /** The chat service's refusal code, as in deploy/chat/README.md; 0 when it gave none. */
  code: number;
  text: string;
  /** Somewhere the viewer can fix it, shown after the text. */
  link?: { href: string; label: string };
}

export interface ChatState {
  levelRevision?: number;
  pollRevision?: number;
  giveawayRevision?: number;
  status: string;
  lines: readonly ChatLine[];
  /** How many messages a busy channel's batches left out. */
  dropped: number;
  /** Signed in and the room has supplied the permissions used to parse commands. */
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
  vip?: boolean;
  banned: boolean;
  timeout_ms: number;
  slow_wait_ms: number;
  followers_only: boolean;
  followers_seconds: number;
  following: boolean;
  followed_ms: number;
  emote_only: boolean;
  delay_seconds?: number;
  /** Absent when this viewer has nothing to acknowledge. */
  warning?: RoomRules["warning"];
}

export const openRoom: RoomRules = {
  slowSeconds: 0,
  holdLinks: false,
  moderator: false,
  vip: false,
  banned: false,
  timeoutUntil: 0,
  nextSendAt: 0,
  followersOnly: false,
  followersSeconds: 0,
  following: true,
  followedAt: 0,
  emoteOnly: false,
  delaySeconds: 0,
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
  delay_seconds?: number;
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
    case 432: // the channel asks for a confirmed email address
      return {
        code,
        text: `${sentence}.`,
        link: { href: "/account#confirm-email", label: "Confirm your email address" },
      };
    default:
      return { code, text: `Not sent: ${message}` };
  }
}

/** One viewer's place in a channel. Each message shows as soon as it arrives. */
export class ChatRoom {
  #state: ChatState = initialChat;
  // This viewer's account, to tell which live time-outs and bans are theirs.
  #userId = "";
  readonly #listeners = new Set<() => void>();
  #log = emptyLog();
  #apply(event: LogEvent) {
    const next = reduceLog(this.#log, event, this.#state.room.moderator);
    this.#log = next;
    if (next.lines !== this.#state.lines || next.dropped !== this.#state.dropped)
      this.#set({ lines: next.lines, dropped: next.dropped });
  }
  #client: Centrifuge | undefined;
  #sub: Subscription | undefined;
  // A moderator's view of the messages still waiting out the chat delay.
  #early: Subscription | undefined;
  // Reads the review queue again, as viewers are not told a message was held.
  #heldTimer: ReturnType<typeof setInterval> | undefined;
  #stopped = false;
  /** How many times this room has joined the channel, so that an old join's answers are known. */
  #joins = 0;
  // Counts what has last said what this viewer's warning is, so that an older answer is dropped.
  #warningRead = 0;

  async acknowledge() {
    const warning = this.#state.room.warning;
    if (!warning || !this.#client) return;
    try {
      await this.#client.rpc("chat:ack", { channel: this.config.channel, id: warning.id });
      this.#warningRead++;
      this.#set({ room: { ...this.#state.room, warning: undefined }, sendError: null });
    } catch {
      this.#set({ sendError: { code: 431, text: "Could not acknowledge warning. Try again." } });
    }
    void this.#readWarning();
  }

  /**
   * Reads this viewer's warning when the service says it changed, or refuses a message for it,
   * and asks again after a failure until a later read takes over.
   */
  async #readWarning() {
    const read = ++this.#warningRead;
    const client = this.#client;
    if (!client || !this.#state.viewer) return;
    for (let failures = 1; ; failures++) {
      try {
        const { data } = await client.rpc("chat:warning", { channel: this.config.channel });
        const room = this.#state.room;
        if (!this.#stopped && read === this.#warningRead && (room.warning?.id ?? "") !== data.id)
          this.#set({ room: { ...room, warning: data.id ? data : undefined }, sendError: null });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, askAgainAfter(failures)));
        if (this.#stopped || read !== this.#warningRead) return;
      }
    }
  }

  readonly config: ChatConfig;
  // A guest never asks for a token, even where a login cookie exists (the overlay).
  readonly #guest: boolean;

  constructor(config: ChatConfig, { guest = false } = {}) {
    this.config = config;
    this.#guest = guest;
  }

  getState = (): ChatState => this.#state;
  async tools(tool: Record<string, string | number>) {
    if (!this.#client) throw new Error("Chat disconnected");
    return (await this.#client.rpc("chat:tools", { channel: this.config.channel, tool })).data;
  }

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
    const { client, name } = this.#guest
      ? guestSession(gatewayUrl)
      : await openSession(gatewayUrl, channel);
    if (this.#stopped) return;
    this.#client = client;
    const sub = client.newSubscription(channel);
    this.#sub = sub;
    this.#set({ viewer: name });

    const report = (what: string) => (event: { error: { message: string } }) => {
      this.#set({ status: `${what}: ${event.error.message}` });
    };
    client.on("disconnected", (event) => this.#set({ status: `disconnected: ${event.reason}` }));
    client.on("error", (event) => {
      // No gateway took the connection: all are full or gone. The client keeps trying.
      if (event.type === "transport") {
        this.#set({ status: "Chat is not available right now. Trying again." });
      } else report("connection error")(event);
    });
    // The gateway sends this to the account's own channel, on every page it has open.
    client.on("publication", ({ data }) => {
      if (data.type === "warning" && data.channel === channel) void this.#readWarning();
    });
    sub.on("error", report("channel error"));
    sub.on("subscribing", () => {
      this.#apply({ type: "reconnect" });
      this.#set({ status: "connecting", canSend: false });
    });
    // A publication is a batch of messages or a moderator's action. A busy channel's batches
    // are samples; `dropped` counts what they left out.
    sub.on("publication", ({ data }) => {
      if (data.type === "giveaway")
        return this.#set({ giveawayRevision: (this.#state.giveawayRevision ?? 0) + 1 });
      if (data.type === "poll")
        return this.#set({ pollRevision: (this.#state.pollRevision ?? 0) + 1 });
      if (data.type === "levels")
        return this.#set({ levelRevision: (this.#state.levelRevision ?? 0) + 1 });
      if (data.type === "delete" || data.type === "reject") this.#apply(data);
      if (data.type !== "batch") {
        this.#moderated(data);
        if (data.type === "approve" || data.type === "reject" || data.type === "delete") {
          void this.#readHeld();
        }
        return;
      }
      this.#apply(data);
    });
    // History is read after subscribing, so no message can fall between the two. This runs
    // again after a reconnect and fills the gap.
    sub.on("subscribed", async () => {
      const join = ++this.#joins;
      for (let failures = 1; ; failures++) {
        try {
          const warningRead = this.#warningRead;
          const { data } = await client.rpc("chat:history", { channel });
          this.#apply({ type: "history", data });
          this.#joinedRoom(data.room as RoomReply, warningRead);
          this.#set({
            canSend: Boolean(name),
            status: name ? `joined ${channel} as ${name}` : `reading ${channel}; sign in to send`,
          });
          return;
        } catch (error) {
          // A later join reads it, or nobody does.
          if (join !== this.#joins || this.#stopped) return;
          const { code, message } = error as { code: number; message: string };
          this.#set({ status: `history failed: ${message}` });
          // The chat service's own refusals, which stay as they are.
          if (code >= 400) return;
        }
        await new Promise((resolve) => setTimeout(resolve, askAgainAfter(failures)));
        if (join !== this.#joins || this.#stopped || sub.state !== "subscribed") return;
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
    this.#early?.removeAllListeners();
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
      this.#apply({ type: "sent", message: (await client.rpc("chat:send", message)).data });
      const { room } = this.#state;
      const slowed = room.slowSeconds > 0 && !room.moderator && !room.vip;
      const nextSendAt = slowed ? Date.now() + room.slowSeconds * 1000 : 0;
      this.#set({ sendError: null, room: { ...room, nextSendAt } });
    } catch (error) {
      const refusal = error as { code?: number; message?: string };
      if (refusal.code === 431) void this.#readWarning();
      this.#set(refusedSend(this.#state.room, refusal.code ?? 0, refusal.message ?? String(error)));
      throw error;
    }
  }

  /**
   * Deletes a message, times out, bans or unbans a user, or sets slow mode, link holding,
   * followers-only chat or the chat delay in this channel, for moderators; the service refuses anyone else. On
   * failure the status line says why and the promise rejects.
   */
  async moderate(
    method:
      | "delete"
      | "raidmode"
      | "note"
      | "warn"
      | "timeout"
      | "ban"
      | "unban"
      | "slow"
      | "links"
      | "followers"
      | "emoteonly"
      | "delay"
      | "clear",
    args: {
      reason?: string;
      id?: string;
      user_id?: string;
      seconds?: number;
      hold?: boolean;
      on?: boolean;
    },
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
    const { data } = await client.rpc("chat:record", {
      channel: this.config.channel,
      user_id: userId,
    });
    return data as Action[];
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

  /**
   * Takes the room's rules from a history reply. `warningRead` is the count of warning reads when
   * the history was asked for: a later one has newer news of the warning than this reply.
   */
  #joinedRoom(reply: RoomReply, warningRead: number): void {
    this.#userId = reply.user_id;
    const now = Date.now();
    const before = this.#state.room.warning;
    let warning = before;
    if (warningRead === this.#warningRead) {
      this.#warningRead++;
      warning = reply.warning;
    }
    this.#set({
      ...(warning?.id !== before?.id && { sendError: null }),
      room: {
        warning,
        slowSeconds: reply.slow_seconds,
        holdLinks: reply.hold_links,
        moderator: reply.moderator,
        vip: reply.vip ?? false,
        banned: reply.banned,
        timeoutUntil: reply.timeout_ms > 0 ? now + reply.timeout_ms : 0,
        nextSendAt: reply.slow_wait_ms > 0 ? now + reply.slow_wait_ms : 0,
        followersOnly: reply.followers_only,
        followersSeconds: reply.followers_seconds,
        following: reply.following,
        followedAt: reply.followed_ms > 0 ? now - reply.followed_ms : 0,
        emoteOnly: reply.emote_only,
        delaySeconds: reply.delay_seconds ?? 0,
      },
    });
    clearInterval(this.#heldTimer);
    if (reply.moderator) {
      this.#readAhead();
      void this.#readHeld();
      this.#heldTimer = setInterval(() => void this.#readHeld(), QUEUE_POLL_MS);
    }
  }

  /**
   * Shows a moderator each delayed message as it is sent. The channel brings it again when
   * viewers may see it, and the log drops the repeat.
   */
  #readAhead(): void {
    if (!this.#client || this.#early) return;
    this.#early = this.#client.newSubscription(modsChannel(this.config.channel));
    this.#early.on("publication", ({ data }) => this.#apply(data));
    this.#early.subscribe();
  }

  /** Applies a moderator's action: clears a user's messages, or changes what this viewer can send. */
  #moderated(event: ModeratorEvent): void {
    if ((event.type === "timeout" || event.type === "ban") && event.user_id && event.at_ms) {
      this.#apply({ type: "clearUser", userId: event.user_id, atMs: event.at_ms });
    }
    if (event.type === "clear" && event.at_ms)
      this.#apply({ type: "clear", atMs: event.at_ms, by: event.by ?? "" });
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
    } else if (event.type === "delay") {
      room.delaySeconds = event.delay_seconds ?? 0;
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
