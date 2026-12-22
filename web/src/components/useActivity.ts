// The owner's live channel events, for the desk and its popped-out activity feed.
import { useEffect, useState } from "react";
import { type ChannelEvent, channelEvents } from "../channel-events.ts";
import { chatConfig } from "../config.ts";

export function useActivity() {
  const [revision, refreshDeck] = useState(0);
  const [events, setEvents] = useState<ChannelEvent[]>([]);
  const [status, setStatus] = useState("Connecting…");
  useEffect(() => {
    let stopped = false;
    let disconnect: (() => void) | undefined;
    const { gatewayUrl } = chatConfig(import.meta.env, "");
    void channelEvents(gatewayUrl, (event) => {
      // Test alerts are for the alert sources. They are not something that happened.
      if (event.test) return;
      if (event.type === "deck.changed") refreshDeck((n) => n + 1);
      // The feed keeps its own list; this only has to hold what it has not yet taken.
      setEvents((rows) => [event, ...rows].slice(0, 100));
    })
      .then((client) => {
        if (stopped) return;
        disconnect = () => client.disconnect();
        client.on("connected", () => {
          refreshDeck((n) => n + 1);
          setStatus("Connected");
        });
        client.on("connecting", () => {
          setStatus("Connecting…");
        });
        client.on("disconnected", () => {
          setStatus("Disconnected. Reload to reconnect.");
        });
        client.connect();
      })
      .catch(() => setStatus("Events unavailable. Reload to retry."));
    return () => {
      stopped = true;
      disconnect?.();
    };
  }, []);
  return { events, status, revision, connected: status === "Connected" };
}
