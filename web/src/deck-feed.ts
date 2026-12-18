import { UnauthorizedError } from "centrifuge";
import { useEffect, useState } from "react";
import { ApiError, api } from "./account-api.ts";
import { channelEvents, type EventGrant } from "./channel-events.ts";
import { chatConfig } from "./config.ts";

export function denied(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status ?? 0);
}

export function useDeckFeed(
  path: string,
  refresh: () => void,
  clear: () => void,
  subscribe = true,
) {
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!subscribe) return;
    let stopped = false;
    let disconnect: (() => void) | undefined;
    async function grant() {
      try {
        return await api<EventGrant>("POST", `${path}/token`);
      } catch (error) {
        if (denied(error)) {
          if (!stopped) clear();
          throw new UnauthorizedError("Deck access ended.");
        }
        throw error;
      }
    }
    void channelEvents(
      chatConfig(import.meta.env, "").gatewayUrl,
      (event) => {
        if (event.type === "deck.changed") void refresh();
      },
      grant,
    )
      .then((client) => {
        if (stopped) return;
        disconnect = () => client.disconnect();
        client.on("connected", () => {
          setLive(true);
          void refresh();
        });
        client.on("connecting", () => setLive(false));
        client.on("disconnected", () => setLive(false));
        client.connect();
      })
      .catch(() => {
        if (!stopped) setLive(false);
      });
    return () => {
      stopped = true;
      disconnect?.();
    };
  }, [subscribe, path, clear, refresh]);
  return subscribe && live;
}
