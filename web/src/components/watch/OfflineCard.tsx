// The player's frame for a channel that is not live (#409): its latest broadcast is the clear next
// thing to watch, while the channel row below the frame owns following and notifications. The page
// swaps this frame for the player when the channel goes live.
import type { ChannelInfo } from "../../channel-info.ts";
import { lastBroadcastText } from "../../offline.ts";
import { formatDuration, type Recording, vodPage } from "../../past.ts";
import { Avatar } from "../Avatar.tsx";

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
      {last?.poster && (
        <img
          className="offline-poster"
          src={last.poster}
          alt=""
          onError={(e) => {
            e.currentTarget.hidden = true;
          }}
        />
      )}
      <Avatar name={name} url={info?.avatar_url} className="badge offline-avatar" />
      <p className="offline-tag">Offline</p>
      <p className="offline-name">{name}</p>
      {last ? (
        <a className="offline-watch btn fill" href={vodPage(stream, last.id)}>
          <span>Watch latest broadcast</span>
          <span className="offline-last">{lastBroadcastText(last, Date.now())}</span>
          <span className="offline-duration">{formatDuration(last.duration_ms)}</span>
        </a>
      ) : (
        <p className="offline-empty">This channel has no past broadcasts yet.</p>
      )}
    </section>
  );
}
