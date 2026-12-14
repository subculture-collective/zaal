// The Channels tab of the Following page: every followed channel as a tile, the live ones first.

import { channelPage } from "../channel.ts";
import { tileOrder } from "../following-tabs.ts";
import { type Followed, lastLiveText } from "../follows.ts";
import { FollowButton } from "./FollowButton.tsx";
import { initial } from "./watch/useLiveChannels.ts";

export function FollowingChannels({ channels }: { channels: Followed[] }) {
  return (
    <ul className="follow-tiles" aria-label="Followed channels">
      {tileOrder(channels).map((channel) => (
        <li key={channel.broadcast} className="follow-tile">
          <a className="follow-tile-link" href={channelPage(channel.broadcast)}>
            <span className="badge" aria-hidden="true">
              {initial(channel.name)}
            </span>
            <span className="follow-tile-name">{channel.name}</span>
            {channel.live ? (
              <span>
                <span className="live">LIVE</span>{" "}
                <span className="mono quiet">
                  {channel.viewers} {channel.viewers === 1 ? "viewer" : "viewers"}
                </span>
              </span>
            ) : (
              <span className="quiet">{lastLiveText(channel.last_live_at, Date.now())}</span>
            )}
          </a>
          <FollowButton channel={channel} />
        </li>
      ))}
    </ul>
  );
}
