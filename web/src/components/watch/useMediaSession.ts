// Connects the watch page's player to the system's media controls (media-session.ts). It follows
// the player, not the route, so the miniature player keeps them while the viewer browses.
import { useEffect } from "react";
import type { Player } from "../../../player/index.ts";
import { type About, bindLive, bindRecording, showMetadata } from "../../media-session.ts";

interface Props {
  /** The live player, while the live picture plays; otherwise null. */
  player: Player | null;
  paused: boolean;
  /** The video of a recording, while one plays; otherwise null. */
  video: HTMLVideoElement | null;
  /** The recording's length in seconds, as the server lists it. */
  recorded: number;
  about: About;
  /** Redraws the page after the system paused or resumed the live player. */
  changed: () => void;
}

export function useMediaSession({ player, paused, video, recorded, about, changed }: Props) {
  const playing = player !== null || video !== null;
  const { title, artist, artwork } = about;
  useEffect(() => {
    const session = navigator.mediaSession;
    if (!session || !playing) return;
    return showMetadata(session, { title, artist, artwork });
  }, [playing, title, artist, artwork]);
  useEffect(() => {
    const session = navigator.mediaSession;
    if (!session) return;
    if (video) return bindRecording(session, video, recorded);
    if (player) return bindLive(session, player, paused, changed);
  }, [video, recorded, player, paused, changed]);
}
