// The channels the viewer follows, in four tabs kept in the URL (following-tabs.ts). Overview: the
// live ones as cards with their category and viewers, then the offline ones with when they were
// last live. Live: the live cards. Videos: recent recordings and clips. Channels: a tile for each.
// Signed out, a prompt to sign in.
import { useEffect, useState } from "react";
import { livePage } from "../browse-tabs.ts";
import { channelPage } from "../channel.ts";
import {
  type FollowingTab,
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
import { Shell } from "./Shell.tsx";
import { useFollows } from "./useFollows.ts";

export function Following() {
  const [{ status, channels }] = useFollows();
  const live = channels.filter((channel) => channel.live);
  const offline = channels.filter((channel) => !channel.live);
  const [tab, setTab] = useState(() => parseFollowingTab(window.location.search));
  useEffect(() => {
    const onPop = () => setTab(parseFollowingTab(window.location.search));
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  const following = status === "ready" && channels.length > 0;
  return (
    <Shell current="following" sidebar>
      <h1>Following</h1>
      <a href="/playlist.html">Playlists</a>{" "}
      {status === "ready" && <a href="/clip.html?favourites">My favourites</a>}
      <nav className="channel-tabs" aria-label="Following sections">
        {followingTabs.map((id) => (
          <TabLink key={id} id={id} current={id === tab} choose={setTab} />
        ))}
      </nav>
      {status === "loading" && (
        <p role="status" className="quiet">
          loading
        </p>
      )}
      {status === "signedOut" && (
        <p>
          <a href="/account.html">Log in or sign up</a> to follow channels and see them here.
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
    </Shell>
  );
}

/** A tab's link: it works as a link (new tab, copy), and a plain click only switches the tab. */
function TabLink({
  id,
  current,
  choose,
}: {
  id: FollowingTab;
  current: boolean;
  choose: (tab: FollowingTab) => void;
}) {
  return (
    <a
      href={followingTabPage(id)}
      aria-current={current ? "page" : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        history.pushState(null, "", followingTabPage(id));
        choose(id);
      }}
    >
      {followingTabLabels[id]}
    </a>
  );
}
