// The player's frame for a channel that is not live (#409): Offline, the channel's name, a link to
// its last broadcast with its age, and Follow with its notification bell. A channel with no
// recording shows only Offline, the name and Follow. The page swaps it for the player when the
// channel goes live.
import type { ChannelInfo } from "../../channel-info.ts";
import { lastBroadcastText } from "../../offline.ts";
import { type Recording, vodPage } from "../../past.ts";
import { Avatar } from "../Avatar.tsx";
import { FollowButton } from "../FollowButton.tsx";

interface Props {
  name: string;
  stream: string;
  info: ChannelInfo | undefined;
  /** The newest finished recording; undefined while loading and when there is none. */
  last: Recording | undefined;
}

export function OfflineCard({ name, stream, info, last }: Props) {
  return (
    <section className="offline-card" aria-label="Offline">
      <Avatar name={name} url={info?.avatar_url} className="badge offline-avatar" />
      <p className="offline-tag">Offline</p>
      <p className="offline-name">{name}</p>
      {last && (
        <a className="offline-last" href={vodPage(stream, last.id)}>
          {lastBroadcastText(last, Date.now())}
        </a>
      )}
      <FollowButton
        channel={{
          name,
          broadcast: stream,
          title: info?.title,
          category: info?.category,
          tags: info?.tags,
          language: info?.language,
          mature: info?.mature,
        }}
      />
    </section>
  );
}
