// A channel emote in a chat row: the image at text height, its code as alternative text and
// tooltip. With animations off, in the viewer's settings or by default for those who ask for
// reduced motion, an animated one shows its first frame.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { watchEmotes } from "../../chat/emotes.ts";
import { getSettings, subscribeSettings } from "../../chat/settings.ts";
import type { Emote } from "../emotes.ts";

/** The emotes of the chat's channel, once read; another channel reads its own. */
export function useEmotes(chatChannel: string): ReadonlyMap<string, Emote> | undefined {
  const [loaded, setLoaded] = useState<{ from: string; emotes: ReadonlyMap<string, Emote> }>();
  // Read again every minute, so that an emote added or removed mid-stream shows.
  useEffect(
    () => watchEmotes(chatChannel, (emotes) => setLoaded({ from: chatChannel, emotes })),
    [chatChannel],
  );
  return loaded?.from === chatChannel ? loaded.emotes : undefined;
}

/** Whether animated emotes move: the viewer's choice, or else unless the browser asks for less motion. */
export function useEmoteAnimations(): boolean {
  const { emoteAnimations } = useSyncExternalStore(subscribeSettings, getSettings);
  const reduced = useSyncExternalStore(subscribeMotion, reducedMotion);
  return emoteAnimations ?? !reduced;
}

export function ChatEmote({ emote }: { emote: Emote }) {
  const still = !useEmoteAnimations();
  const [missing, setMissing] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);

  // A canvas draws an animated image's first frame, and a PNG, GIF or WebP may be animated.
  useEffect(() => {
    if (!still) return;
    const image = new Image();
    image.onload = () => {
      canvas.current?.getContext("2d")?.drawImage(image, 0, 0, emote.width, emote.height);
    };
    image.onerror = () => setMissing(true);
    image.src = emote.url;
    return () => {
      image.onload = image.onerror = null;
    };
  }, [still, emote]);

  if (missing) return emote.code;
  const shared = {
    className: "chat-emote",
    title: emote.code,
    width: emote.width,
    height: emote.height,
  };
  return still ? (
    <canvas {...shared} ref={canvas} role="img" aria-label={emote.code} />
  ) : (
    <img {...shared} src={emote.url} alt={emote.code} onError={() => setMissing(true)} />
  );
}

const motion = "(prefers-reduced-motion: reduce)";
const reducedMotion = () => matchMedia(motion).matches;

function subscribeMotion(listener: () => void): () => void {
  const query = matchMedia(motion);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
