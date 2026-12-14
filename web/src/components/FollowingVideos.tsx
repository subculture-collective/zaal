// The Videos tab of the Following page: recordings and clips of the followed channels, newest
// first, as cards that link to where they play.

import { categoryPage } from "../category.ts";
import { channelPage } from "../channel.ts";
import {
  type FollowingVideo,
  followingVideos,
  videoDate,
  videoTitle,
} from "../following-videos.ts";
import { formatDuration, formatViews } from "../past.ts";
import { List, useLoaded } from "./Channel.tsx";

export function FollowingVideos({ broadcasts }: { broadcasts: string[] }) {
  // Following or unfollowing a channel changes whose videos these are.
  const state = useLoaded<FollowingVideo>(
    (signal) => followingVideos(signal),
    `following-videos:${broadcasts.join(",")}`,
  );
  return (
    <List state={state} empty="No recordings or clips from the channels you follow yet.">
      {(videos) => (
        <ul className="cards" aria-label="Recent videos from followed channels">
          {videos.map((video) => (
            <VideoCard key={`${video.kind}/${video.id}`} video={video} />
          ))}
        </ul>
      )}
    </List>
  );
}

function VideoCard({ video }: { video: FollowingVideo }) {
  return (
    <li className="card">
      <a className="card-title" href={video.page}>
        {videoTitle(video)}
      </a>
      <p className="card-meta">
        <a className="channel" href={channelPage(video.broadcast)}>
          {video.channel}
        </a>
        {video.category && (
          <span className="quiet">
            {" · "}
            <a className="category-link" href={categoryPage(video.category)}>
              {video.category}
            </a>
          </span>
        )}
      </p>
      <p className="card-live mono quiet">
        {video.kind === "clip" ? "Clip" : "Recording"} · {videoDate(video.at)}
      </p>
      <p className="card-live mono quiet">
        {formatDuration(video.duration_ms)} · {formatViews(video.views)}
      </p>
    </li>
  );
}
