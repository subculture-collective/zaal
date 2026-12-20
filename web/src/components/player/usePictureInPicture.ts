// Connects picture in picture (pip.ts) to the player frame. It lasts as long as the frame, so
// the miniature player keeps a floating window, and closing the player, the offline card or the
// mature warning taking its place leaves it.
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { Player } from "../../../player/index.ts";
import { pictureInPicture } from "../../pip.ts";

/** How long a refusal stays on the picture. */
const NOTICE_MS = 6_000;

interface Props {
  frame: RefObject<HTMLDivElement | null>;
  /** Where the player draws its picture. */
  container: RefObject<HTMLDivElement | null>;
  /** The live player; a recording's video is not its to pause. */
  player: Player | null;
  recorded: boolean;
  /** Redraws the page after the live player was paused here. */
  changed: () => void;
}

export function usePictureInPicture({ frame, container, player, recorded, changed }: Props) {
  const [available, setAvailable] = useState(false);
  const [active, setActive] = useState(false);
  const [notice, setNotice] = useState("");
  const controller = useRef<ReturnType<typeof pictureInPicture>>(undefined);
  const now = useRef({ player, recorded, changed });
  now.current = { player, recorded, changed };

  useEffect(() => {
    if (!frame.current || !container.current) return;
    let pausing: ReturnType<typeof setTimeout> | undefined;
    const made = pictureInPicture(container.current, frame.current, {
      state(offered, open) {
        setAvailable(offered);
        setActive(open);
        if (open) setNotice("");
      },
      refused: setNotice,
      keepDrawing: (keep) => now.current.player?.keepDrawing(keep),
      closed(video) {
        // Closing a window pauses its video. The live player is told, so Play resumes it. The
        // pause may land just after the window has gone, hence the wait.
        pausing = setTimeout(() => {
          const { player, recorded, changed } = now.current;
          if (recorded || !player || !video.isConnected || !video.paused) return;
          player.pause();
          changed();
        }, 100);
      },
    });
    controller.current = made;
    return () => {
      clearTimeout(pausing);
      made.close();
      controller.current = undefined;
    };
  }, [frame, container]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const toggle = useCallback(() => {
    setNotice("");
    controller.current?.toggle();
  }, []);

  return { available, active, notice, toggle };
}
