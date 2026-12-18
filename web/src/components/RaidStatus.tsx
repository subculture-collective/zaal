import { useEffect, useState } from "react";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";

// Read on every join so a desk opened mid-raid also shows the deadline.
export function RaidStatus({ channel }: { channel: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    let stopped = false;
    let close = () => {};
    const show = (until?: number) => {
      if (stopped) return;
      setStatus(
        until && until > Date.now()
          ? `Raid mode on until ${new Date(until).toLocaleTimeString()}. Only followers with day-old accounts can chat, at most once every ten seconds.`
          : "Raid mode off.",
      );
    };
    async function connect() {
      const { client, name } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
      if (stopped) {
        client.disconnect();
        return;
      }
      // A missing chat token opens a guest session. Guests cannot read moderation state.
      if (!name) {
        setStatus("Raid mode status unavailable.");
        return;
      }
      close = () => client.disconnect();
      const sub = client.newSubscription(channel);
      sub.on("publication", ({ data }) => {
        if (data.type === "raidmode") show(data.until_ms);
      });
      sub.on("subscribed", async () => {
        try {
          const { data } = await client.rpc("chat:raidmode", { channel });
          show(data.until_ms);
        } catch {
          if (!stopped) setStatus("Raid mode status unavailable.");
        }
      });
      sub.on("subscribing", () => {
        if (!stopped) setStatus("Checking raid mode…");
      });
      sub.subscribe();
      client.connect();
    }
    void connect().catch(() => {
      if (!stopped) setStatus("Raid mode status unavailable.");
    });
    return () => {
      stopped = true;
      close();
    };
  }, [channel]);
  return <p aria-live="polite">{status}</p>;
}
