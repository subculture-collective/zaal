// The Videos tab of the Following page: the newest recordings and clips of the channels the viewer
// follows, as controld's GET /api/following/videos lists them (control/README.md#following-videos).

/** A recording or a clip. The server mixes them and sorts them by `at`, newest first. */
export interface FollowingVideo {
  kind: "recording" | "clip";
  /** The recording's name, or the clip's ID. */
  id: string;
  broadcast: string;
  /** The display name of the channel's streamer. */
  channel: string;
  /** What the channel or the clip's creator called it; empty when none was set. */
  title: string;
  category?: string;
  /** The display name of the viewer who made a clip. */
  by?: string;
  /** When a recording began, or a clip was made: the sort key. */
  at: string;
  duration_ms: number;
  views: number;
  /** Where it plays. */
  page: string;
}

/** What a card calls the video: its title, or a plain description of it. */
export function videoTitle(video: Pick<FollowingVideo, "kind" | "title" | "by" | "at">): string {
  if (video.title) return video.title;
  if (video.kind === "clip") return `Clip by ${video.by ?? "a viewer"}`;
  return `Broadcast of ${videoDate(video.at)}`;
}

/** A video's date, as a short local date and time. */
export function videoDate(at: string, locale?: string): string {
  const time = Date.parse(at);
  return Number.isNaN(time)
    ? ""
    : new Date(time).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
}

/** The newest videos of the channels the viewer follows; throws with the server's reason. */
export async function followingVideos(signal?: AbortSignal): Promise<FollowingVideo[]> {
  const response = await fetch("/api/following/videos", { signal });
  // Without a bucket the server keeps no recordings.
  if (response.status === 503) return [];
  if (!response.ok) throw new Error(`following videos: ${response.status}`);
  return ((await response.json()) as { videos: FollowingVideo[] }).videos;
}
