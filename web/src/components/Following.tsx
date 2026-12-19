// The channels the viewer follows, in four tabs kept in the URL (following-tabs.ts). Overview: the
// live ones as cards with their category and viewers, then the offline ones with when they were
// last live. Live: the live cards. Videos: recent recordings and clips. Channels: a tile for each.
// Signed out, a prompt to sign in.
import { Link, useLocation } from "react-router";
import { livePage } from "../browse-tabs.ts";
import { channelPage } from "../channel.ts";
import {
  followingTabLabels,
  followingTabPage,
  followingTabs,
  parseFollowingTab,
} from "../following-tabs.ts";
import { lastLiveText } from "../follows.ts";
import "../styles/channel.css";
import "../styles/directory.css";
import "../styles/follow.css";
import { Avatar } from "./Avatar.tsx";
import { Card } from "./Directory.tsx";
import { FollowButton } from "./FollowButton.tsx";
import { FollowingChannels } from "./FollowingChannels.tsx";
import { FollowingVideos } from "./FollowingVideos.tsx";
import { useFollows } from "./useFollows.ts";

export function Following() {
  const [{ status, channels }] = useFollows();
  const live = channels.filter((channel) => channel.live);
  const offline = channels.filter((channel) => !channel.live);
  const tab = parseFollowingTab(useLocation().search);
  const following = status === "ready" && channels.length > 0;
  return (
    <>
      <h1>Following</h1>
      <a href="/playlists">Playlists</a>{" "}
      {status === "ready" && <a href="/clips?favourites">My favourites</a>}
      <nav className="channel-tabs" aria-label="Following sections">
        {followingTabs.map((id) => (
          <Link
            key={id}
            to={followingTabPage(id)}
            aria-current={id === tab ? "page" : undefined}
            preventScrollReset
          >
            {followingTabLabels[id]}
          </Link>
        ))}
      </nav>
      {status === "loading" && (
        <p role="status" className="quiet">
          loading
        </p>
      )}
      {status === "signedOut" && (
        <p>
          <a href="/account">Log in or sign up</a> to follow channels and see them here.
        </p>
      )}
      {status === "ready" && channels.length === 0 && (
        <p>
          You do not follow any channels yet. <a href={livePage()}>Browse live channels</a> and
          press Follow.
        </p>
      )}
      {following && tab === "live" && live.length === 0 && (
        <p>
          None of the channels you follow is live. <a href={livePage()}>Browse live channels</a>.
        </p>
      )}
      {following && tab === "videos" && (
        <FollowingVideos broadcasts={channels.map((channel) => channel.broadcast)} />
      )}
      {following && tab === "channels" && <FollowingChannels channels={channels} />}
      {(tab === "overview" || tab === "live") && live.length > 0 && (
        <>
          <h2>Live now</h2>
          <ul className="cards" aria-label="Followed channels that are live">
            {live.map((channel) => (
              <Card
                key={channel.broadcast}
                channel={{ ...channel, started_at: channel.started_at ?? undefined }}
              />
            ))}
          </ul>
        </>
      )}
      {tab === "overview" && offline.length > 0 && (
        <>
          <h2>Offline</h2>
          <ul className="follow-rows" aria-label="Followed channels that are offline">
            {offline.map((channel) => (
              <li key={channel.broadcast}>
                <Avatar name={channel.name} url={channel.avatar_url} />
                <span className="follow-who">
                  <a className="channel" href={channelPage(channel.broadcast)}>
                    {channel.name}
                  </a>
                  <span className="quiet">{lastLiveText(channel.last_live_at, Date.now())}</span>
                </span>
                <FollowButton channel={channel} />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
