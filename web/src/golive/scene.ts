// The scene the browser stream shows: the channel's presentation, which the desk's other controls,
// the OBS source and the Stage mix use too. A scene picked here counts at once, whatever the server
// says, because a streamer who hides the camera wants it hidden now. Another control's scene
// follows within a few seconds.

import { api } from "../account-api.ts";
import type { Presentation, Scene } from "../presentation-state.ts";

let shown: Presentation = {};
/** What the server said last. The same again changes nothing, so a refused pick stays. */
let known = "";
let asking = 0;
let picks = 0;
const listeners = new Set<() => void>();

export const scene = {
  get: (): Presentation => shown,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /** Reads the channel's scene. Without an answer the scene stays. */
  async refresh(): Promise<void> {
    const before = picks;
    const next = await api<Presentation>("GET", "/api/channel/presentation").catch(() => undefined);
    // A pick made meanwhile is newer than this answer.
    if (!next || asking || picks !== before) return;
    const said = JSON.stringify(next);
    if (said === known) return;
    known = said;
    show(next);
  },

  /** Shows a scene here, then everywhere else. Rejects when the server does not take it. */
  async choose(channel: string, name: Scene): Promise<void> {
    picks++;
    asking++;
    show(name === "live" ? {} : { ...shown, screen: name });
    try {
      const path = `/api/channels/${encodeURIComponent(channel)}/commands`;
      await api("POST", path, { action: "scene", value: name });
      known = "";
    } finally {
      asking--;
    }
    // The server keeps the screen's title and countdown.
    await scene.refresh();
  },
};

function show(next: Presentation): void {
  shown = next;
  for (const listener of listeners) listener();
}
