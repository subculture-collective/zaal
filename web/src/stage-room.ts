// What the Stage page holds apart from React: the control plane's calls (control/README.md#stage),
// and the tiles of the people on stage, kept as plain data so a track can be added to or taken
// from one without touching a video element. The page is components/Stage.tsx.

import type { Track } from "livekit-client";

/** What the control plane hands a guest or the streamer to join a LiveKit room. */
export interface Join {
  room: string;
  url: string;
  token: string;
  identity: string;
}

/** Calls the API and returns the JSON reply, or throws the server's message. */
export async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  init: { signal?: AbortSignal } = {},
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const reply = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(reply.error ?? `${response.status} ${response.statusText}`);
  return reply as T;
}

/** The part of a LiveKit participant a tile reads. */
export interface Who {
  identity: string;
  name?: string;
  attributes: Readonly<Record<string, string>>;
}

export interface StageTile {
  identity: string;
  /** The participant's name, or their identity when they have none. */
  name: string;
  /** "streamer" or "guest"; empty when LiveKit has not told us. */
  role: string;
  local: boolean;
  video?: Track;
  /** A remote participant's microphone. Your own is never played back. */
  audio?: Track;
  /** They turned their camera off: the track stays published, but sends no picture. */
  cameraOff: boolean;
  /** They muted their microphone: the track stays published, but sends silence. */
  micMuted: boolean;
}

/** Whether the tile has a picture to show; without one it shows the person's name. */
export const hasPicture = (tile: StageTile): boolean => tile.video !== undefined && !tile.cameraOff;

/** What the figure's caption adds to the name: ", camera off" and ", muted". */
export function stateNote({ video, cameraOff, micMuted }: StageTile): string {
  const parts = [];
  // A camera that was off when the person joined has no track here yet, like none at all.
  if (cameraOff || !video) parts.push("camera off");
  if (micMuted) parts.push("microphone muted");
  return parts.join(", ");
}

/** The words under a tile: the name, the role in brackets, and ", you" for your own. */
export function caption({ name, role, local }: StageTile): string {
  return `${name}${role ? ` (${role})` : ""}${local ? ", you" : ""}`;
}

/** The tiles with this participant's track in theirs; their tile is made on first use. */
export function withTrack(tiles: StageTile[], track: Track, who: Who, local: boolean): StageTile[] {
  const found = tiles.find((tile) => tile.identity === who.identity);
  const tile: StageTile = found ?? {
    identity: who.identity,
    name: who.name || who.identity,
    role: who.attributes.role ?? "",
    local,
    cameraOff: false,
    micMuted: false,
  };
  let next = tile;
  if (track.kind === "video") next = { ...tile, video: track };
  else if (!local) next = { ...tile, audio: track };
  return found ? tiles.map((other) => (other === found ? next : other)) : [...tiles, next];
}

/** The tiles without this track; its participant's tile stays. */
export function withoutTrack(tiles: StageTile[], track: Track): StageTile[] {
  return tiles.map((tile) => ({
    ...tile,
    video: tile.video === track ? undefined : tile.video,
    audio: tile.audio === track ? undefined : tile.audio,
  }));
}

/** The tiles with this participant's camera or microphone marked muted or not; others are left. */
export function withMuted(
  tiles: StageTile[],
  identity: string,
  kind: "video" | "audio",
  muted: boolean,
): StageTile[] {
  return tiles.map((tile) =>
    tile.identity !== identity
      ? tile
      : kind === "video"
        ? { ...tile, cameraOff: muted }
        : { ...tile, micMuted: muted },
  );
}

/** What the page says when the host muted your microphone; you can unmute yourself. */
export const hostMutedNote = "The host muted your microphone";

/** What the page says after the room ended your visit: the host removed you, or you left. */
export function leftNote(removedByHost: boolean): string {
  return removedByHost ? "The host removed you from the stage" : "left the stage";
}

/** Whether `me` may mute or remove `tile`: the streamer, on a guest who is not themselves. */
export function canModerate(me: StageTile | undefined, tile: StageTile): boolean {
  return me?.local === true && me.role === "streamer" && !tile.local && tile.role === "guest";
}

/** The question of the confirmation before a guest is removed. */
export const removeQuestion = (name: string): string => `Remove ${name} from the stage?`;

/**
 * What removing a guest also does. The invite goes with them, so it stops admitting anyone, and
 * other guests who came in on the same link stay on stage until they are removed too.
 */
export const removeConsequence =
  "They are disconnected, and the invite link they used stops working for everyone who has it. Other guests on stage stay.";

/** The control plane's address for one guest of a room, which the host mutes or removes. */
export function guestPath(room: string, identity: string): string {
  return `/api/stage/rooms/${encodeURIComponent(room)}/guests/${encodeURIComponent(identity)}`;
}

/** Mutes a guest's microphone. They are told, and may unmute themselves. */
export const muteGuest = (room: string, identity: string): Promise<unknown> =>
  api("POST", `${guestPath(room, identity)}/mute`);

/** Disconnects a guest and revokes the invite they joined with. */
export const removeGuest = (room: string, identity: string): Promise<unknown> =>
  api("DELETE", guestPath(room, identity));
