import { useEffect, useState } from "react";
import { watchViewer } from "../viewer.ts";

export function PointBalance({ channel }: { channel: string }) {
  const [viewer, setViewer] = useState<string | null>(null);
  useEffect(() => watchViewer((user) => setViewer(user?.name ?? null)), []);
  if (!viewer || !/^[a-z0-9_]{3,25}$/.test(channel)) return null;
  return <Balance key={`${viewer}/${channel}`} channel={channel} />;
}

function Balance({ channel }: { channel: string }) {
  const [value, setValue] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    async function read() {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const response = await fetch(`/api/channels/${channel}/points`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          setValue(null);
          return;
        }
        const { balance } = await response.json();
        setValue(Number.isSafeInteger(balance) ? balance : null);
      } catch {
        setValue(null);
      } finally {
        busy = false;
      }
    }
    void read();
    const timer = setInterval(read, 5000);
    document.addEventListener("visibilitychange", read);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [channel]);
  return value === null ? null : (
    <span className="quiet" title="Your channel points">
      {value.toLocaleString()} points
    </span>
  );
}
