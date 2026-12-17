import { Centrifuge } from "centrifuge";

const hour = 3600000;

// Use the same half-open intervals as qoe-report -from START -every 1h.
export function report(start, write) {
  let last = start;
  let joined = false;
  let subscribedMs = 0;
  let samples = [];
  let dropped = 0;

  function flush(end) {
    samples.sort((a, b) => a - b);
    const percentile = (p) => samples[Math.ceil(samples.length * p) - 1] ?? null;
    write({
      from: new Date(start).toISOString(),
      to: new Date(end).toISOString(),
      subscribedMs,
      count: samples.length,
      dropped,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      p99Ms: percentile(0.99),
    });
    start = end;
    samples = [];
    subscribedMs = dropped = 0;
  }

  return function update(now, event) {
    while (now >= start + hour) {
      if (joined) subscribedMs += start + hour - last;
      last = start + hour;
      flush(last);
    }
    if (joined) subscribedMs += now - last;
    last = now;
    if (typeof event === "boolean") joined = event;
    if (event === "stop" && now > start) flush(now);
    if (event?.type !== "batch" || !joined) return;
    if (Number.isSafeInteger(event.dropped)) dropped += event.dropped;
    for (const { received_at_ms: received } of event.messages) {
      if (Number.isSafeInteger(received)) samples.push(now - received);
    }
  };
}

if (import.meta.main) {
  const [url, broadcast] = process.argv.slice(2);
  if (!url || !broadcast) throw new Error("usage: node scripts/chat-report.mjs WS_URL BROADCAST");
  const client = new Centrifuge(url);
  const sub = client.newSubscription(`chat:${broadcast.split("/")[0]}`);
  const update = report(Date.now(), (row) => console.log(JSON.stringify(row)));
  sub.on("subscribed", () => update(Date.now(), true));
  sub.on("subscribing", () => update(Date.now(), false));
  sub.on("unsubscribed", () => update(Date.now(), false));
  sub.on("publication", ({ data }) => update(Date.now(), data));
  const timer = setInterval(() => update(Date.now()), 1000);
  function stop() {
    clearInterval(timer);
    update(Date.now(), "stop");
    client.disconnect();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  sub.subscribe();
  client.connect();
}
