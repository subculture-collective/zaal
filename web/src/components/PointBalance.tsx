import { useEffect, useRef, useState } from "react";
import "../styles/about.css";
import "../styles/points.css";
import { watchViewer } from "../viewer.ts";
import { Rewards } from "./Rewards.tsx";

type Props = { channel: string; inline?: boolean };
export function PointBalance({ channel, inline }: Props) {
  const [viewer, setViewer] = useState<string | null>(null);
  useEffect(() => watchViewer((user) => setViewer(user?.name ?? null)), []);
  if (!viewer || !/^[a-z0-9_]{3,25}$/.test(channel)) return null;
  return <Balance key={`${viewer}/${channel}`} channel={channel} inline={inline} />;
}

function Balance({ channel, inline }: Props) {
  const panel = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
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
  if (inline)
    return value === null ? null : <strong>{value.toLocaleString()} points available</strong>;
  return (
    <>
      <button
        className="reward-trigger"
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          panel.current?.showModal();
        }}
      >
        {value !== null && <span title="Your channel points">{value.toLocaleString()} points</span>}
        Rewards
      </button>
      <dialog
        ref={panel}
        className="reward-panel"
        aria-label="Rewards"
        onClose={() => setOpen(false)}
      >
        <header>
          <strong>
            {value === null ? "Rewards" : `${value.toLocaleString()} points available`}
          </strong>
          <button className="btn" type="button" onClick={() => panel.current?.close()}>
            Close
          </button>
        </header>
        {open && <Rewards channel={channel} />}
      </dialog>
    </>
  );
}
