// What a streamer puts first on their channel's home tab, and the channels they suggest (#790).

import { useEffect, useState } from "react";
import { Link } from "react-router";
import { channelPage } from "../channel.ts";
import { type ChannelHome, featuredPath } from "../channel-home.ts";
import type { Clip } from "../clips.ts";
import { pastBroadcasts, type Recording } from "../past.ts";
import { Avatar } from "./Avatar.tsx";
import { ClipCard, PastCard } from "./PastCard.tsx";

/** The channel's choices, or undefined while loading and when they cannot be read. */
export function useChannelHome(channel: string): ChannelHome | undefined {
  const [home, setHome] = useState<ChannelHome>();
  useEffect(() => {
    const controller = new AbortController();
    setHome(undefined);
    fetch(featuredPath(channel), { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : undefined))
      .then(setHome)
      // The home tab is whole without them.
      .catch(() => {});
    return () => controller.abort();
  }, [channel]);
  return home;
}

export function FeaturedItem({
  broadcast,
  featured,
}: {
  broadcast: string;
  featured: ChannelHome["featured"];
}) {
  // A recording's card needs its length and views, which the recordings list has.
  const recordingId = featured?.type === "recording" ? featured.id : undefined;
  const [recording, setRecording] = useState<Recording>();
  useEffect(() => {
    let current = true;
    setRecording(undefined);
    if (recordingId) {
      pastBroadcasts(broadcast)
        .then((all) => current && setRecording(all?.find((r) => r.id === recordingId)))
        .catch(() => {});
    }
    return () => {
      current = false;
    };
  }, [broadcast, recordingId]);
  if (!featured?.item || (recordingId && !recording)) return null;
  const playlist = featured.item as { title: string; items: number };
  return (
    <section className="channel-row" aria-labelledby="featured" data-testid="featured">
      <h2 id="featured">Featured</h2>
      {featured.type === "playlist" ? (
        <p>
          <a className="btn" href={`/playlists?id=${encodeURIComponent(featured.id)}`}>
            {playlist.title}
          </a>{" "}
          <span className="quiet">
            Playlist · {playlist.items} {playlist.items === 1 ? "item" : "items"}
          </span>
        </p>
      ) : (
        <ul className="channel-list cards">
          {recording ? (
            <PastCard broadcast={broadcast} item={recording} onChannel />
          ) : (
            <ClipCard clip={featured.item as Clip} onChannel />
          )}
        </ul>
      )}
    </section>
  );
}

export function SuggestedChannels({
  name,
  channels,
}: {
  name: string;
  channels: ChannelHome["suggested"];
}) {
  if (channels.length === 0) return null;
  return (
    <section className="channel-row" aria-labelledby="suggested" data-testid="suggested">
      <h2 id="suggested">{name} suggests</h2>
      <ul className="channel-categories">
        {channels.map((channel) => (
          <li key={channel.broadcast}>
            <Link className="channel-suggested" to={channelPage(channel.broadcast)}>
              <Avatar name={channel.name} url={channel.avatar_url} />
              {channel.name}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
