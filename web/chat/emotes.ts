// The emotes a chat shows: those of the streamer's channel it belongs to, by code. No DOM, so
// it runs under `node --test`. See control/README.md#emotes.
import { channelOfStream } from "../src/channel-info.ts";
import { type Emote, emotesPath } from "../src/emotes.ts";

type Get = (path: string) => Promise<Response>;

/** How often an open chat reads its emotes again, so that one added or removed shows. */
export const EMOTE_REFRESH_MS = 60_000;

/**
 * Reads the emotes for `chatChannel` (`chat:alice.hang`). A chat that is no streamer's channel
 * has none. Rejects if the list cannot be read.
 */
export async function loadEmotes(
  chatChannel: string,
  get: Get = fetch,
): Promise<ReadonlyMap<string, Emote>> {
  const channel = channelOfStream(chatChannel.replace(/^chat:/, ""));
  if (!channel) return new Map();
  const response = await get(emotesPath(channel));
  if (response.status === 404) return new Map();
  if (!response.ok) throw new Error(`emotes: ${response.status}`);
  const { emotes } = (await response.json()) as { emotes: Emote[] };
  return new Map(emotes.map((emote) => [emote.code, emote]));
}

/** Whether two sets of emotes show the same: the same codes with the same images. */
export function sameEmotes(a: ReadonlyMap<string, Emote>, b: ReadonlyMap<string, Emote>): boolean {
  if (a.size !== b.size) return false;
  for (const [code, emote] of a) if (b.get(code)?.url !== emote.url) return false;
  return true;
}

/**
 * Reads the emotes for `chatChannel` now and every `every` milliseconds, and gives them to
 * `changed` the first time and whenever they differ. A read that fails keeps what was given.
 * Returns a function that stops it.
 */
export function watchEmotes(
  chatChannel: string,
  changed: (emotes: ReadonlyMap<string, Emote>) => void,
  { every = EMOTE_REFRESH_MS, get = fetch as Get } = {},
): () => void {
  let last: ReadonlyMap<string, Emote> | undefined;
  let stopped = false;
  const read = () =>
    loadEmotes(chatChannel, get).then(
      (emotes) => {
        if (stopped || (last && sameEmotes(last, emotes))) return;
        last = emotes;
        changed(emotes);
      },
      // Offline or the control plane is down: the codes stay as they are.
      () => {},
    );
  void read();
  const timer = setInterval(read, every);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
