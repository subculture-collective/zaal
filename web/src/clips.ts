// Clips: up to 60 s of a recording, or the last 30 s of a live stream, that a signed-in viewer
// marks. controld keeps them (control/README.md#clips); each has its own page at /clips/<id>.

import { channelOf } from "./channel.ts";

export interface Reactions {
  votes: number;
  voted: boolean;
  favourite: boolean;
  signed_in: boolean;
}

export interface Clip {
  reactions?: Reactions;
  id: string;
  broadcast: string;
  recording: string;
  /** The display name of the viewer who made it. */
  by: string;
  /** Capture time of its first frame; null without a clock. */
  started_at: string | null;
  poster?: string;
  duration_ms: number;
  created_at: string;
  playlist: string;
  page: string;
  /** How many times its page was opened. */
  views: number;
  category?: string;
  /** What its creator named it; absent until then. */
  title?: string;
  /** Set on the clip page when the viewer made the clip and may still rename it. */
  can_rename?: boolean;
  /** Set on the clip page when the viewer made the clip or streams the channel it was made on. */
  can_delete?: boolean;
}

/** A clip has a durable, shareable address. Legacy clip.html?id= links remain supported. */
export function clipPage(id: string): string {
  return `/clips/${encodeURIComponent(id)}`;
}

/** Reads a clip ID from either its clean path or its old query-string address. */
export function clipID(pathname: string, search: string): string {
  if (pathname.startsWith("/clips/")) {
    const segment = pathname.slice("/clips/".length);
    if (segment && !segment.includes("/")) {
      try {
        return decodeURIComponent(segment);
      } catch {
        return "";
      }
    }
  }
  return new URLSearchParams(search).get("id") ?? "";
}

/** The longest title, in characters; controld enforces it too. */
export const MAX_TITLE = 100;

/** A clip's title, or a plain description of it before it is renamed. */
export function clipTitle(clip: Pick<Clip, "title" | "by">): string {
  return clip.title || `Clip by ${clip.by}`;
}

/** Renames a clip; the server lets its creator do so for 24 hours after making it. */
export async function renameClip(id: string, title: string): Promise<Clip> {
  const response = await fetch(`/api/clips/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `cannot rename (${response.status})`);
  return body;
}

/** Deletes a clip, which its creator and its channel's streamer may do; throws with controld's reason. */
export async function deleteClip(id: string): Promise<void> {
  const response = await fetch(`/api/clips/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (response.ok) return;
  const body = await response.json().catch(() => ({}));
  throw new Error(body.error ?? `cannot delete (${response.status})`);
}

/** What the clip page says when it has no clip to show: controld's reason as a sentence. */
export function missingClipText(status: number, reason?: string): string {
  const text = (reason ?? "").trim() || `no such clip (${status})`;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
}

/** What the page says once the viewer has deleted the clip. */
export const CLIP_DELETED = "This clip was deleted.";

/**
 * The longest clip of a recording, and the length the watch page clips of a live stream
 * (controld accepts up to 60 s of one).
 */
export const MAX_CLIP_MS = 60_000;
export const MAX_LIVE_CLIP_MS = 30_000;

export type ClipRequest =
  | { broadcast: string; recording: string; start_ms: number; duration_ms: number; title?: string }
  /** Live: the clip ends at the frame captured at `at_ms`, or at the newest stored one. */
  | { broadcast: string; duration_ms: number; at_ms?: number; title?: string };

/**
 * The request for a clip of what the viewer is watching. On a recording it starts at the
 * position on screen and lasts `lengthSeconds`; live, it is the last 30 s, ending at the frame
 * captured at `atMs` (the one on screen) when that is known.
 */
export function clipRequest(from: {
  broadcast: string;
  recording?: string;
  positionSeconds: number;
  lengthSeconds: number;
  atMs?: number;
}): ClipRequest {
  if (from.recording) {
    return {
      broadcast: from.broadcast,
      recording: from.recording,
      start_ms: Math.round(from.positionSeconds * 1000),
      duration_ms: from.lengthSeconds * 1000,
    };
  }
  return { broadcast: from.broadcast, duration_ms: MAX_LIVE_CLIP_MS, at_ms: from.atMs };
}

/** Whether someone is signed in, who may make clips. */
export async function signedIn(): Promise<boolean> {
  return (await fetch("/api/me").catch(() => undefined))?.ok ?? false;
}

/**
 * Whether the viewer may clip this channel, so the player can leave the button out. Unknown
 * counts as yes: controld checks again when the clip is made.
 */
export async function mayClip(broadcast: string): Promise<boolean> {
  const path = `/api/channels/${encodeURIComponent(channelOf(broadcast))}/clip-access`;
  const response = await fetch(path).catch(() => undefined);
  if (!response?.ok) return true;
  const body = await response.json().catch(() => ({}));
  return body.allowed !== false;
}

/** Makes a clip; throws with controld's reason if it refuses. */
export async function createClip(request: ClipRequest): Promise<Clip> {
  const response = await fetch("/api/clips", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `clip: ${response.status}`);
  return body;
}

/** Shows a link to a new clip in `output`, or why it failed. */
export function showClip(output: HTMLElement, made: Promise<Clip>): Promise<void> {
  output.textContent = "clipping…";
  return made.then(
    (clip) => {
      const link = document.createElement("a");
      link.id = "clip-link";
      link.href = clip.page;
      link.textContent = new URL(clip.page, location.href).href;
      output.replaceChildren("Clip: ", link);
    },
    (error: Error) => {
      output.textContent = `cannot clip: ${error.message}`;
    },
  );
}

export interface Tag {
  slug: string;
  name: string;
  parent?: string;
}

export function tagLink(slug: string) {
  return `/tag?tag=${encodeURIComponent(slug)}`;
}
