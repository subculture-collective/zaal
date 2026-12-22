// The chat modes of the streamer's channel as they stand, and the calls that change them.
import type { Centrifuge } from "centrifuge";
import { useCallback, useEffect, useRef, useState } from "react";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import { applyMode, type ChatModes, type ModeEvent, roomModes } from "../quick-actions.ts";

/** Connects only while `wanted`, so a strip with no chat action opens no connection. */
export function useChatModes(channel: string, wanted: boolean) {
  const [modes, setModes] = useState<ChatModes>();
  const [problem, setProblem] = useState("");
  const chat = useRef<Centrifuge>(undefined);

  useEffect(() => {
    if (!wanted) return;
    let stopped = false;
    let close = () => {};
    async function connect() {
      const { client, name } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
      if (stopped) return client.disconnect();
      // Without a chat token the session is a guest's, which may change nothing.
      if (!name) return setProblem("Chat actions are unavailable. Reload to retry.");
      close = () => client.disconnect();
      const sub = client.newSubscription(channel);
      sub.on("publication", ({ data }) => setModes((old) => old && applyMode(old, data)));
      sub.on("subscribing", () => setModes(undefined));
      // Read after every join, so a change made while disconnected is not missed.
      sub.on("subscribed", async () => {
        try {
          const [history, raid] = await Promise.all([
            client.rpc("chat:history", { channel }),
            client.rpc("chat:raidmode", { channel }),
          ]);
          if (stopped) return;
          chat.current = client;
          setModes(roomModes(history.data.room, raid.data.until_ms));
          setProblem("");
        } catch {
          if (!stopped) setProblem("Could not read chat modes. Reload to retry.");
        }
      });
      sub.subscribe();
      client.connect();
    }
    void connect().catch(() => {
      if (!stopped) setProblem("Chat actions are unavailable. Reload to retry.");
    });
    return () => {
      stopped = true;
      chat.current = undefined;
      close();
    };
  }, [channel, wanted]);

  /** Calls chat:<method>; rejects with the service's reason. */
  const act = useCallback(
    async (method: string, args: Record<string, unknown> = {}) => {
      if (!chat.current) throw new Error("Chat is not connected yet.");
      const { data } = await chat.current.rpc(`chat:${method}`, { channel, ...args });
      // The publication says the same; this shows it at once.
      setModes((old) => old && applyMode(old, data as ModeEvent));
    },
    [channel],
  );

  return { modes, problem, act };
}
