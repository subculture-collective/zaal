// The scene the browser stream shows: the channel's presentation, which the desk's other controls,
// the OBS source and the Stage mix use too. A scene picked here counts at once, whatever the server
// says, because a streamer who hides the camera wants it hidden now. Another control's scene
// follows within a few seconds.
//
// No late or failed answer may undo a pick. That could put the camera back in the picture of a
// streamer who thinks it is hidden.

import { api } from "../account-api.ts";
import type { Presentation, Scene } from "../presentation-state.ts";

let shown: Presentation = {};
let sure = false;
/** What the server said last. Nothing before its first answer, and after a pick it accepted. */
let known: string | undefined;
/** The server refused the last pick, which stays until another control changes the scene. */
let refused = false;
/** Picks and readings are numbered in the order they begin, and `newest` is the last that counted. */
let turn = 0;
let newest = 0;
/** How many picks the server has not answered. */
let waiting = 0;
let sending: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

export const scene = {
  get: (): Presentation => shown,
  /** Whether the scene is known: read from the server, or picked here. */
  sure: (): boolean => sure,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /** Reads the channel's scene. Without an answer the scene stays. */
  async refresh(): Promise<void> {
    if (waiting) return;
    const mine = ++turn;
    const next = await api<Presentation>("GET", "/api/channel/presentation").catch(() => undefined);
    if (!next || mine < newest) return;
    newest = mine;
    const said = JSON.stringify(next);
    const news = known === undefined ? !refused : said !== known;
    known = said;
    if (!news) return;
    refused = false;
    show(next);
  },

  /** Shows a scene here, then everywhere else. Rejects when the server does not take it. */
  async choose(channel: string, name: Scene): Promise<void> {
    const mine = ++turn;
    newest = mine;
    waiting++;
    show(name === "live" ? {} : { ...shown, screen: name });
    // One after the other, so that the server ends with the last pick. One that a newer pick has
    // overtaken is not sent.
    const before = sending;
    const sent = before.then(async () => {
      if (mine < newest) return;
      const path = `/api/channels/${encodeURIComponent(channel)}/commands`;
      await api("POST", path, { action: "scene", value: name });
      known = undefined;
      refused = false;
    });
    sending = sent.catch(() => {});
    try {
      await sent;
    } catch (error) {
      refused = true;
      if (mine === newest) throw error;
    } finally {
      waiting--;
    }
    // The server keeps the screen's title and countdown.
    await scene.refresh();
  },
};

function show(next: Presentation): void {
  shown = next;
  sure = true;
  for (const listener of listeners) listener();
}
