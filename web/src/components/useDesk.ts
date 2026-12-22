// The moderator console's connection: it joins the channel, keeps the shown messages, the held
// queue, the open user and the audit log up to date, and runs the moderator calls. Everything
// it opens is closed when the page goes away.

import type { Centrifuge } from "centrifuge";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { modsChannel } from "../../chat/modes.ts";
import { openSession } from "../chat-session.ts";
import {
  type Action,
  addMessage,
  type Held,
  type Message,
  QUEUE_POLL_MS,
  type UserHistory,
  withoutUser,
} from "../moderation.ts";
import { addToLog } from "../session-log.ts";

export interface OpenUser {
  id: string;
  name: string;
}

export interface Audit {
  actions: Action[];
  /** The entry the next page of the log starts before; none on the last page. */
  before?: number;
}

const failed = (what: string, error: unknown) => `${what} failed: ${(error as Error).message}`;

export function useDesk(
  gatewayUrl: string,
  channel: string,
  admin: boolean,
  setStatus: Dispatch<SetStateAction<string>>,
) {
  const clientRef = useRef<Centrifuge | null>(null);
  /** The same as `user`, for calls that run after the render that set it. */
  const userRef = useRef<OpenUser | null>(null);
  /** The signed-in name, and the names behind the user ids seen, for the session's log. */
  const myName = useRef("");
  const names = useRef(new Map<string, string>());
  const [messages, setMessages] = useState<Message[]>([]);
  const [queue, setQueue] = useState<Held[]>([]);
  const [holdLinks, setHoldLinks] = useState(false);
  const [user, setUser] = useState<OpenUser | null>(null);
  const [history, setHistory] = useState<UserHistory>({ messages: [], actions: [] });
  const [audit, setAudit] = useState<Audit>({ actions: [] });
  /** The channel's actions seen since the page opened, newest first. */
  const [seen, setSeen] = useState<Action[]>([]);

  const note = useCallback(
    (actions: readonly Action[]): void => {
      const named = actions
        .filter((action) => action.channel === channel)
        .map((action) => ({
          ...action,
          user: action.user || names.current.get(action.user_id ?? ""),
        }));
      setSeen((log) => addToLog(log, named));
    },
    [channel],
  );
  const learn = useCallback((messages: readonly Message[]): void => {
    for (const m of messages) names.current.set(m.user_id, m.user);
  }, []);

  /** Shows the messages held for review, oldest first, and the link rule. */
  const readQueue = useCallback(async (): Promise<void> => {
    const client = clientRef.current;
    if (!client) return;
    try {
      const { data } = await client.rpc("chat:pending", { channel });
      const review = data as { messages: Held[]; hold_links: boolean };
      setHoldLinks(review.hold_links);
      learn(review.messages ?? []);
      setQueue(review.messages ?? []);
    } catch (error) {
      setStatus(failed("review queue", error));
    }
  }, [channel, learn, setStatus]);

  /** Shows a user's recent messages and the actions against them. */
  const readUser = useCallback(async (): Promise<void> => {
    const client = clientRef.current;
    const open = userRef.current;
    if (!client || !open) return;
    try {
      const { data } = await client.rpc("chat:user", { channel, user_id: open.id });
      if (userRef.current !== open) return;
      setHistory(data as UserHistory);
      note((data as UserHistory).actions ?? []);
    } catch (error) {
      setStatus(failed("user history", error));
    }
  }, [channel, note, setStatus]);

  /** Shows the audit log's latest page, or the page before an entry. */
  const readAudit = useCallback(
    async (before?: number): Promise<void> => {
      const client = clientRef.current;
      if (!client) return;
      try {
        const { data } = await client.rpc("chat:audit", before ? { before } : {});
        const page = data as Audit;
        setAudit((shown) => ({
          actions: before ? [...shown.actions, ...page.actions] : page.actions,
          before: page.before,
        }));
      } catch (error) {
        setStatus(failed("audit log", error));
      }
    },
    [setStatus],
  );

  /** Reads the queue, the open user and the audit log again after an action. */
  const refresh = useCallback((): void => {
    void readQueue();
    void readUser();
    if (admin) void readAudit();
  }, [admin, readQueue, readUser, readAudit]);

  /** Calls a moderator method in the console's channel unless `args` names another. */
  const act = useCallback(
    async (method: string, args: Record<string, unknown>): Promise<void> => {
      const client = clientRef.current;
      if (!client) return;
      const name = method.replace("chat:", "");
      try {
        const { data } = await client.rpc(method, { channel, ...args });
        // The reply is the action, and unlike what the channel publishes we know who did it.
        if (data?.type) note([{ ...(data as Action), moderator: myName.current }]);
        setStatus(`done: ${name}`);
        // A deletion in another channel publishes nothing here.
        refresh();
      } catch (error) {
        setStatus(failed(name, error));
      }
    },
    [channel, note, refresh, setStatus],
  );

  /** Acts against the open user, in the console's channel. */
  const against = useCallback(
    (method: string, extra = {}) => {
      const open = userRef.current;
      if (open) void act(method, { user_id: open.id, ...extra });
    },
    [act],
  );

  const open = useCallback(
    async (id: string, name: string): Promise<void> => {
      const next = { id, name };
      userRef.current = next;
      setUser(next);
      await readUser();
    },
    [readUser],
  );

  useEffect(() => {
    let cancelled = false;
    let close = () => {};

    async function join(): Promise<void> {
      const { client, name } = await openSession(gatewayUrl);
      if (cancelled) {
        client.disconnect();
        return;
      }
      clientRef.current = client;
      myName.current = name ?? "";
      const sub = client.newSubscription(channel);
      // What the page showed when this connection started. Anything newer, such as the result of
      // an action taken while the channel loads, stays when the loading ends.
      let atStart = "";
      sub.on("subscribing", () => {
        setStatus((shown) => {
          atStart = shown;
          return shown;
        });
      });
      sub.on("subscribed", async () => {
        try {
          const { data } = await client.rpc("chat:history", { channel });
          learn((data.messages ?? []) as Message[]);
          setMessages((shown) => ((data.messages ?? []) as Message[]).reduce(addMessage, shown));
          await readQueue();
          setStatus((shown) =>
            shown === atStart || shown.startsWith("channel error:")
              ? `moderating ${channel} as ${name}`
              : shown,
          );
        } catch (error) {
          setStatus(failed("history", error));
        }
      });
      sub.on("publication", ({ data }) => {
        if (data.type === "batch") {
          learn(data.messages as Message[]);
          setMessages((shown) => (data.messages as Message[]).reduce(addMessage, shown));
          return;
        }
        // Another moderator's action, or one of ours.
        note([data as Action]);
        if (data.type === "delete") setMessages((shown) => shown.filter((m) => m.id !== data.id));
        if ((data.type === "timeout" || data.type === "ban") && data.user_id) {
          setMessages((shown) => withoutUser(shown, data.user_id, data.at_ms));
        }
        if (data.type === "clear")
          setMessages((shown) => shown.filter((m) => m.received_at_ms > data.at_ms));
        refresh();
      });
      sub.on("error", (event) => setStatus(`channel error: ${event.error.message}`));
      sub.subscribe();
      // Messages still waiting out the chat delay, which the channel brings only later.
      const early = client.newSubscription(modsChannel(channel));
      early.on("publication", ({ data }) => {
        learn(data.messages as Message[]);
        setMessages((shown) => (data.messages as Message[]).reduce(addMessage, shown));
      });
      early.subscribe();
      client.connect();
      const timer = setInterval(() => void readQueue(), QUEUE_POLL_MS);
      if (admin) void readAudit();
      close = () => {
        clearInterval(timer);
        client.removeSubscription(sub);
        client.removeSubscription(early);
        client.disconnect();
        clientRef.current = null;
      };
    }

    join().catch((error) => {
      if (!cancelled) setStatus(failed("chat", error));
    });
    return () => {
      cancelled = true;
      close();
    };
  }, [gatewayUrl, channel, admin, learn, note, readQueue, readAudit, refresh, setStatus]);

  return {
    async preview(phrase: string) {
      const client = clientRef.current;
      if (!client) throw new Error("Chat disconnected");
      const { data } = await client.rpc("chat:nuke_preview", { channel, phrase });
      return data as { preview: string; messages: Message[] };
    },
    messages,
    queue,
    holdLinks,
    setHoldLinks,
    user,
    history,
    audit,
    seen,
    act,
    against,
    open,
    readAudit,
  };
}
