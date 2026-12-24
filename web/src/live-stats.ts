// The producer desk's stats strip: what GET /api/channel/stats answers, how each figure reads,
// and which tiles a streamer has hidden. No framework here, so node:test covers it.

export type IngestState = "healthy" | "low" | "none" | "unmeasured" | "unknown";

/** The reply for the caller's own channel. The figures are there only while it is live. */
export type LiveStats =
  | { live: false }
  | {
      live: true;
      seconds: number;
      viewers: number;
      follows: number;
      ingest: { state: IngestState; kbps: number };
    };

export const statTiles = [
  { id: "time", label: "Session time" },
  { id: "viewers", label: "Viewers" },
  { id: "follows", label: "Follows this stream" },
  { id: "bitrate", label: "Ingest bitrate" },
] as const;
export type StatTile = (typeof statTiles)[number]["id"];

/** Seconds as h:mm:ss. */
export function duration(seconds: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

export function bitrate({ state, kbps }: { state: IngestState; kbps: number }): {
  value: string;
  note: string;
} {
  const value = kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${kbps} kbps`;
  switch (state) {
    case "healthy":
      return { value, note: "Healthy" };
    case "low":
      return { value, note: "Low" };
    case "none":
      return { value: "None", note: "Nothing arrives from streaming software" };
    case "unmeasured":
      return { value: "—", note: "Not measured over WHIP" };
    default:
      return { value: "—", note: "Not available" };
  }
}

// Kept in this browser, apart for each account that signs in here: there is no store for a
// user's desk settings on the server.
const key = (user: string) => `zaal-desk-hidden-stats:${user}`;

export function hiddenTiles(
  user: string,
  storage: Pick<Storage, "getItem"> = localStorage,
): StatTile[] {
  try {
    const saved: unknown = JSON.parse(storage.getItem(key(user)) ?? "[]");
    return Array.isArray(saved)
      ? statTiles.map((tile) => tile.id).filter((id) => saved.includes(id))
      : [];
  } catch {
    return [];
  }
}

export function saveHiddenTiles(
  user: string,
  hidden: StatTile[],
  storage: Pick<Storage, "setItem"> = localStorage,
): void {
  try {
    storage.setItem(key(user), JSON.stringify(hidden));
  } catch {
    // Kept for this page only.
  }
}
