import type { ReactNode } from "react";
import { categoryPage } from "../category.ts";
import { channelOf, channelPage } from "../channel.ts";
import { clipTitle } from "../clips.ts";
import { formatDuration, formatViews, type Recording, vodPage } from "../past.ts";
import type { SearchResults } from "../search.ts";
import { relativeAge } from "../watch-info.ts";
import "../styles/directory.css";

type ClipMatch = SearchResults["clips"][number];

export function ClipCard({ clip, onChannel }: { clip: ClipMatch; onChannel?: boolean }) {
  return <PastCard broadcast={clip.broadcast} item={clip} onChannel={onChannel} />;
}

export function PastCard({
  broadcast,
  item,
  onChannel,
  start,
  children,
}: {
  broadcast: string;
  item: Recording | ClipMatch;
  onChannel?: boolean;
  start?: number;
  children?: ReactNode;
}) {
  const clip = "page" in item;
  const date = clip ? item.created_at : item.started_at;
  const age = relativeAge(date, Date.now());
  const title = clip
    ? clipTitle(item)
    : item.title || (date ? new Date(date).toLocaleString() : "Past broadcast");
  return (
    <li className={clip ? "card past-card" : "card past-card channel-video"}>
      <a className="past-link" href={clip ? item.page : vodPage(broadcast, item.id, start)}>
        <span className="past-poster">
          {item.poster && (
            <img
              key={item.poster}
              src={item.poster}
              alt=""
              loading="lazy"
              onError={(event) => {
                event.currentTarget.hidden = true;
              }}
            />
          )}
          <span className="mono past-duration">{formatDuration(item.duration_ms)}</span>
        </span>
        <span className="card-title">
          {title}
          {clip && item.title && ` by ${item.by}`}
        </span>
      </a>
      <div className="card-body">
        {(!onChannel || item.category) && (
          <p className="card-meta">
            {!onChannel && (
              <a className="channel" href={channelPage(broadcast)}>
                {channelOf(broadcast)}
              </a>
            )}
            {!onChannel && item.category && " · "}
            {item.category && (
              <a className="category-link" href={categoryPage(item.category)}>
                {item.category}
              </a>
            )}
          </p>
        )}
        <p className="quiet">
          {formatViews(item.views ?? 0)}
          {age && ` · ${age}`}
        </p>
        {children}
      </div>
    </li>
  );
}
