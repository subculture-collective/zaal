// A recording as one MP4 file, which controld makes as it is downloaded; see control/README.md
// (Downloading a recording).
import { ApiError } from "./account-api.ts";
import type { Recording } from "./past.ts";

export function filePath(broadcast: string, id: string): string {
  return `/api/vods/${encodeURIComponent(broadcast)}/${encodeURIComponent(id)}/download.mp4`;
}

/** What the file is saved as: its title and the day it began, where the streamer is. */
export function fileName(row: Pick<Recording, "id" | "title" | "started_at">): string {
  // Swedish dates are written 2026-01-31, which sorts.
  const day = row.started_at ? new Date(row.started_at).toLocaleDateString("sv-SE") : row.id;
  return `${row.title || "Past broadcast"} ${day}.mp4`;
}

/** The file's size in words, or throws why the server does not give it. */
export async function fileSize(path: string): Promise<string> {
  const response = await fetch(path, { headers: { Range: "bytes=0-0" } });
  if (!response.ok) {
    const reply = await response.json().catch(() => ({}));
    throw new ApiError(reply.error ?? `${response.status} ${response.statusText}`, response.status);
  }
  const bytes = Number(response.headers.get("Content-Range")?.split("/")[1]);
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`;
}
