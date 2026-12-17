import { useEffect, useRef, useState } from "react";
import "../styles/obs.css";

declare global {
  interface Window {
    zaalOBS?: (index?: number) => Promise<string[] | null>;
  }
}

export function ObsControls() {
  const [actions, setActions] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const poll = useRef<Promise<string[] | null> | undefined>(undefined);
  useEffect(() => {
    let active = true;
    let timer: number;
    async function refresh() {
      if (busy) return;
      poll.current = window.zaalOBS?.().catch(() => null);
      const result = await poll.current;
      if (active) {
        setActions(result ?? null);
        timer = window.setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [busy]);
  async function run(index: number) {
    setBusy(true);
    await poll.current;
    try {
      setActions((await window.zaalOBS?.(index)) ?? null);
    } catch {
      setActions(null);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="obs-controls">
      <h2>Local OBS</h2>
      <p role="status">
        {actions
          ? "Connected"
          : "Disconnected. Start or restart the local OBS launcher and confirm your account in the terminal."}
      </p>
      {actions?.map((label, index) => (
        <button
          className="btn"
          type="button"
          disabled={busy}
          key={label}
          onClick={() => void run(index)}
        >
          {label}
        </button>
      ))}
    </section>
  );
}
