import type { Channel } from "./components/Directory.tsx";

// A failed read (null) says nothing about which streams went offline.
type Listener = (channels: Channel[] | null) => void;
const listeners = new Set<Listener>();
let latest: Channel[] | null | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let controller: AbortController;

async function refresh(signal: AbortSignal) {
  let channels: Channel[] | null = null;
  try {
    const response = await fetch("/api/directory", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data.channels)) channels = data.channels;
    }
  } catch {
    // Retry on the normal schedule.
  }
  if (signal.aborted) return;
  latest = channels;
  timer = setTimeout(refresh, 10_000, signal);
  for (const listener of listeners) listener(channels);
}

export function subscribeDirectory(listener: Listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    controller = new AbortController();
    void refresh(controller.signal);
  } else if (latest !== undefined) {
    listener(latest);
  }
  return () => {
    if (listeners.delete(listener) && !listeners.size) {
      controller.abort();
      clearTimeout(timer);
      latest = undefined;
    }
  };
}
