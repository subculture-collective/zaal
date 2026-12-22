// The editor's preview: the alerts source itself in a frame, at a source's size and scaled to
// fit, so what it shows is what OBS would.

import { useCallback, useEffect, useRef, useState } from "react";
import { alertText } from "../alert-queue.ts";
import { type AlertKind, type AlertLook, alertAmounts } from "../alert-settings.ts";
import type { ChannelEvent } from "../channel-events.ts";

const width = 800;
const height = 450;

/** A made-up event of each type, for the preview's words. */
function sample(kind: AlertKind, amount: string): ChannelEvent {
  const event = { id: "preview", at: 0 };
  switch (kind) {
    case "follow":
      return { ...event, type: "follow", value: "River" };
    case "raid":
      return {
        ...event,
        type: "raid.in",
        name: "River",
        amount,
        value: `Raid from River with ${amount} viewers`,
      };
    case "redemption":
      return { ...event, type: "redemption", value: "River redeemed Hydrate", amount };
    case "clip":
      return { ...event, type: "clip" };
    case "poll":
      return { ...event, type: "poll.result", name: "Pizza", amount };
    case "goal":
      return { ...event, type: "goal.reached", value: amount };
  }
}

const amounts: Partial<Record<AlertKind, number>> = {
  raid: 25,
  redemption: 100,
  poll: 12,
  goal: 100,
};

export function AlertPreview({
  kind,
  look,
  minimum,
}: {
  kind: AlertKind;
  look: AlertLook;
  /** A variant's minimum, so that its words are read with an amount it would be shown for. */
  minimum: number;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [scale, setScale] = useState(1);
  const [backdrop, setBackdrop] = useState("checkered");
  const [loads, setLoads] = useState(0);
  const amount = alertAmounts[kind] ? String(minimum || amounts[kind]) : "";
  const label = alertText(sample(kind, amount), look.message);
  const show = useCallback(
    (play: boolean) => frame.current?.contentWindow?.zaalAlertPreview?.(label, look, play),
    [label, look],
  );
  // Again once the frame has loaded, which is when it can first be told.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loads is that signal.
  useEffect(() => show(false), [show, loads]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setScale(Math.min(1, entry.contentRect.width / width));
    });
    if (stage.current) observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="alert-preview">
      <div
        ref={stage}
        className="alert-stage"
        data-backdrop={backdrop}
        style={{ height: height * scale }}
      >
        <iframe
          ref={frame}
          title="Alert preview"
          src="/alerts.html?preview=1"
          loading="lazy"
          allow="autoplay"
          tabIndex={-1}
          width={width}
          height={height}
          style={{ transform: `scale(${scale})` }}
          onLoad={() => setLoads((n) => n + 1)}
        />
      </div>
      <button className="btn" type="button" onClick={() => show(true)}>
        Play alert
      </button>
      <label>
        Preview background
        <select value={backdrop} onChange={(event) => setBackdrop(event.target.value)}>
          <option value="checkered">Checkered</option>
          <option value="black">Black</option>
          <option value="white">White</option>
        </select>
      </label>
    </div>
  );
}
