// The time under the pointer on the seek bar: the hook the bar's range input reports its pointer
// to, and the label it shows. Hidden on touch, where there is no pointer to rest on the bar.
import {
  type PointerEvent,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { hoversBar, labelLeft, secondsAtPointer, seekTime } from "../../seek-label.ts";

interface Hover {
  /** The pointer's distance from the player's left edge. */
  x: number;
  frameWidth: number;
  seconds: number;
}

export function useSeekLabel(frame: RefObject<HTMLElement | null>) {
  const [hover, setHover] = useState<Hover | null>(null);
  const move = useCallback(
    (event: PointerEvent<HTMLInputElement>, duration: number) => {
      const bounds = frame.current?.getBoundingClientRect();
      const seconds = secondsAtPointer(
        event.clientX,
        event.currentTarget.getBoundingClientRect(),
        duration,
      );
      if (!bounds || seconds === undefined || !hoversBar(event.pointerType)) {
        setHover(null);
        return;
      }
      setHover({ x: event.clientX - bounds.left, frameWidth: bounds.width, seconds });
    },
    [frame],
  );
  const leave = useCallback(() => setHover(null), []);
  return { hover, move, leave };
}

/** Sits in the control bar, above the seek bar; the bar is as wide as the player. */
export function SeekLabel({ hover }: { hover: Hover | null }) {
  const label = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  const text = hover ? seekTime(hover.seconds) : "";
  // The label's width is known after it is drawn; it is measured again when its text changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `text` is what changes the width
  useLayoutEffect(() => {
    if (label.current) setWidth(label.current.offsetWidth);
  }, [text]);
  if (!hover) return null;
  return (
    <span
      ref={label}
      className="player-seek-label"
      aria-hidden="true"
      style={{ left: labelLeft(hover.x, width, hover.frameWidth) }}
    >
      {text}
    </span>
  );
}
