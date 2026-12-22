import assert from "node:assert/strict";
import test from "node:test";
import { channelEvents } from "./channel-events.ts";

test("server subscriptions ignore other channels and replay after reconnect", async () => {
  const received: string[] = [];
  const channel = "events:alice";
  const client = await channelEvents(
    "ws://127.0.0.1:34266/connection/websocket",
    (e) => received.push(e.id),
    async () => ({ channel, token: "test", expires_at: "" }),
  );
  const data = { id: "one", at: 1, type: "follow" };
  client.emit("publication", { channel: "events:bob", data });
  client.emit("publication", { channel, data });
  client.emit("publication", { channel, data });
  client.emit("publication", { channel, data: { ...data, id: "two", at: 2 } });
  client.emit("publication", { channel, data });
  client.emit("publication", { channel, data: { id: "goal", at: 3, type: "goal.reached" } });
  assert.deepEqual(received, ["one", "two", "goal"]);
  client.disconnect();
});
