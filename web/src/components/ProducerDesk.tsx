import { type ReactNode, useEffect, useState } from "react";
import type { User } from "../account-api.ts";
import { broadcastOf } from "../channel.ts";
import { type ChannelEvent, channelEvents } from "../channel-events.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import { subscribeDirectory } from "../directory-poll.ts";
import { channelOf } from "../emotes.ts";
import { moderates } from "../my-roles.ts";
import { type DeskLink, type DeskSection, deskSections, ownsChannel } from "../sections.ts";
import { watchViewer } from "../viewer.ts";
import { BroadcastSummaries } from "./BroadcastSummaries.tsx";
import { ChannelInfoSection } from "./ChannelInfo.tsx";
import { ChannelModerators } from "./ChannelModerators.tsx";
import { ChannelSwitcher, useHelped } from "./ChannelSwitcher.tsx";
import { ChatCommands } from "./ChatCommands.tsx";
import { ClipRoom } from "./ClipRoom.tsx";
import { DeckAvailability } from "./DeckAvailability.tsx";
import { DeckPanel } from "./DeckPanel.tsx";
import { DeckSettings } from "./DeckSettings.tsx";
import { EmotesSection } from "./Emotes.tsx";
import { FeaturedSettings } from "./FeaturedSettings.tsx";
import { GiveawayDesk } from "./GiveawayDesk.tsx";
import { Goals } from "./Goals.tsx";
import { Markers } from "./Markers.tsx";
import { Metadata } from "./Metadata.tsx";
import { MixLayers } from "./MixLayers.tsx";
import { ObsControls } from "./ObsControls.tsx";
import { PointDesk } from "./PointDesk.tsx";
import { PointSettings } from "./PointSettings.tsx";
import { PollDesk } from "./Polls.tsx";
import { Predictions } from "./Predictions.tsx";
import { PresentationSettings } from "./PresentationSettings.tsx";
import { QuickActions } from "./QuickActions.tsx";
import { QuickAddSettings } from "./QuickAdd.tsx";
import { RaidStatus } from "./RaidStatus.tsx";
import { Raids } from "./Raids.tsx";
import { RewardDesk } from "./Rewards.tsx";
import { RolesDesk } from "./RolesDesk.tsx";
import { SafetyGroups } from "./SafetyGroups.tsx";
import { SectionLayout } from "./SectionLayout.tsx";
import { StreamCommands } from "./StreamCommands.tsx";
import { StreamKeySection } from "./StreamKey.tsx";
import { StreamPlayback } from "./StreamPlayback.tsx";
import { StreamSources } from "./StreamSources.tsx";
import { TestAlerts } from "./TestAlerts.tsx";
// The settings forms are the account page's panels (.panel), so they bring its styles.
import "../styles/account.css";
import "../styles/desk.css";

export function ProducerDesk() {
  const target = new URLSearchParams(location.search).get("predictions");
  const room = new URLSearchParams(location.search).get("channel")?.toLowerCase();
  const [user, setUser] = useState<User | null>();
  useEffect(() => watchViewer(setUser), []);
  const helping = room && /^[a-z0-9_]{3,25}$/.test(room) && room !== (user && channelOf(user.name));
  const helped = useHelped(user?.name);
  const own = user && ownsChannel(user.role) ? channelOf(user.name) : undefined;
  // A deck helper who does not moderate the channel gets the deck and nothing else.
  const mod = !!user && !!room && moderates(helped, room, user.role);
  if (user && !target && !helping && ownsChannel(user.role))
    return (
      <Desk
        streamer={user.role === "streamer"}
        key={user.name}
        channel={channelOf(user.name)}
        onUser={setUser}
        switcher={<ChannelSwitcher channels={helped} current={own} own={own} />}
      />
    );
  return (
    <>
      <h1>{user && helping && !target ? `Producer desk for ${room}` : "Producer desk"}</h1>
      {user && !target && <ChannelSwitcher channels={helped} current={room} own={own} />}
      {user === undefined ? (
        <p>Checking access…</p>
      ) : user && target ? (
        <div className="producer">
          <Predictions channel={target} mode="desk" />
        </div>
      ) : user && helping ? (
        <div className="producer">
          <DeckAvailability key={`availability-${user.name}`} channel={room} />
          <DeckPanel key={user.name} channel={room} />
          {mod && (
            <>
              <Markers key={`markers-${room}`} channel={room} />
              <StreamCommands channel={room} />
              <PointDesk channel={room} />
              <PollDesk channel={room} owner={false} />
              <a href={`/moderate?broadcast=${broadcastOf(room)}`}>Open moderation console</a>
            </>
          )}
        </div>
      ) : (
        <p>
          {helped.length
            ? "Choose a channel above to help run it."
            : "Sign in as a channel owner or administrator to use the desk."}
        </p>
      )}
    </>
  );
}

interface DeskProps {
  channel: string;
  streamer: boolean;
  /** Making a stream key changes the account, which the stream key panel reads back. */
  onUser: (user: User) => void;
  /** The way to the channels this account helps run, above the open section. */
  switcher: ReactNode;
}

/** The streamer's own desk: every section of deskSections, each with its panel below. */
function Desk({ channel, streamer, onUser, switcher }: DeskProps) {
  const broadcast = broadcastOf(channel);
  const activity = useActivity();
  const [air, setAir] = useState("Checking stream…");
  useEffect(
    () =>
      subscribeDirectory((rows) => {
        setAir(
          !rows
            ? "Stream status unavailable"
            : rows.some((row) => row.broadcast === broadcast)
              ? "On air"
              : "Offline",
        );
      }),
    [broadcast],
  );
  return (
    <SectionLayout<DeskSection, Exclude<DeskSection, DeskLink>>
      title="Producer desk"
      label="Desk sections"
      status={
        <>
          <p className="desk-air" data-air={air === "On air" || undefined}>
            {channel} · {air}
          </p>
          <RaidStatus channel={`chat:${broadcast}`} />
        </>
      }
      notice={switcher}
      sections={deskSections}
      links={[{ label: "Account settings", href: "/account" }]}
      panels={{
        live: (
          <>
            <QuickActions key={channel} channel={channel} />
            <div className="producer">
              <div>
                <Metadata channel={channel} />
                <Markers channel={channel} />
                <StreamCommands channel={channel} />
              </div>
              <div>
                <MixLayers />
                <ObsControls />
                <Activity events={activity.events} status={activity.status} />
              </div>
            </div>
          </>
        ),
        deck: (
          <>
            <div className="producer">
              <div>
                <DeckPanel channel={channel} ownerFeed={activity} />
              </div>
              <div>
                <DeckAvailability channel={channel} />
              </div>
            </div>
            <div className="desk-settings">
              <DeckSettings key={channel} />
              <QuickAddSettings key={`quick-${channel}`} />
            </div>
          </>
        ),
        clips: (
          <div className="producer">
            <ClipRoom />
          </div>
        ),
        polls: (
          <div className="producer">
            <div>
              <PollDesk channel={channel} />
              <Predictions channel={channel} mode="desk" />
            </div>
            <GiveawayDesk channel={channel} />
          </div>
        ),
        points: (
          <>
            <div className="producer">
              <RewardDesk channel={channel} />
              <PointDesk channel={channel} />
            </div>
            <div className="desk-settings">
              <PointSettings key={channel} />
            </div>
          </>
        ),
        roles: (
          <div className="producer">
            <RolesDesk channel={channel} />
          </div>
        ),
        channel: (
          <div className="desk-settings">
            <StreamKeySection onUser={onUser} />
            <ChannelInfoSection channel={channel} />
            <FeaturedSettings key={channel} channel={channel} />
          </div>
        ),
        chat: (
          <div className="desk-settings">
            <ChannelModerators channel={channel} />
            <ChatCommands channel={channel} />
            <EmotesSection channel={channel} />
            <SafetyGroups key={`groups-${channel}`} />
          </div>
        ),
        raids: (
          <div className="producer">
            <Raids broadcast={broadcast} />
            {streamer && <Catches channel={`chat:${broadcast}`} />}
          </div>
        ),
        overlays: (
          <div className="producer">
            <div>
              <Overlays broadcast={broadcast} />
              <Goals channel={channel} />
            </div>
            <PresentationSettings />
          </div>
        ),
        summary: (
          <div className="producer">
            <BroadcastSummaries broadcast={broadcast} />
            <StreamPlayback />
            <StreamSources />
          </div>
        ),
      }}
    />
  );
}

function Overlays({ broadcast }: { broadcast: string }) {
  const chat = new URL("/overlay.html", location.origin);
  chat.searchParams.set("broadcast", broadcast);
  const [test, setTest] = useState(0);
  return (
    <>
      <section>
        <h2>Chat overlay</h2>
        <label>
          Browser source URL
          <input readOnly value={chat.href} onFocus={(e) => e.target.select()} />
        </label>
        <p className="quiet">Test events play here only. Viewers won’t see them.</p>
        {test > 0 && <iframe key={test} title="Test events" src="/overlay.html?demo=1" />}
        <div className="desk-foot">
          <button type="button" className="btn" onClick={() => setTest((n) => n + 1)}>
            Send test event
          </button>
          <a href={chat.href} target="_blank" rel="noreferrer">
            Preview chat
          </a>
        </div>
      </section>
      <TestAlerts />
      <section>
        <h2>Deck overlay</h2>
        <p>Add ?next=1 to the OBS URL to show the next approved title.</p>
        <div className="desk-foot">
          <a href="/deck-overlay.html?setup=1" target="_blank" rel="noreferrer">
            Pair deck browser source
          </a>
        </div>
      </section>
    </>
  );
}

function useActivity() {
  const [revision, refreshDeck] = useState(0);
  const [events, setEvents] = useState<ChannelEvent[]>([]);
  const [status, setStatus] = useState("Connecting…");
  useEffect(() => {
    let stopped = false;
    let disconnect: (() => void) | undefined;
    const { gatewayUrl } = chatConfig(import.meta.env, "");
    void channelEvents(gatewayUrl, (event) => {
      // Test alerts are for the alert sources. They are not something that happened.
      if (event.test) return;
      if (event.type === "deck.changed") refreshDeck((n) => n + 1);
      setEvents((rows) => [event, ...rows].slice(0, 20));
    })
      .then((client) => {
        if (stopped) return;
        disconnect = () => client.disconnect();
        client.on("connected", () => {
          refreshDeck((n) => n + 1);
          setStatus("Connected");
        });
        client.on("connecting", () => {
          setStatus("Connecting…");
        });
        client.on("disconnected", () => {
          setStatus("Disconnected. Reload to reconnect.");
        });
        client.connect();
      })
      .catch(() => setStatus("Events unavailable. Reload to retry."));
    return () => {
      stopped = true;
      disconnect?.();
    };
  }, []);
  return { events, status, revision, connected: status === "Connected" };
}

function Activity({ events, status }: { events: ChannelEvent[]; status: string }) {
  return (
    <section>
      <h2>Recent events</h2>
      <p role="status">{status}</p>
      <p className="quiet">Up to 20 events received since opening this desk.</p>
      <ul>
        {events.map((event) => (
          <li key={event.id}>
            {new Date(event.at / 1000).toLocaleTimeString()} · {event.type} {event.value}
          </li>
        ))}
      </ul>
    </section>
  );
}

type Catch = { id: string; rule: string; user: string; at_ms: number; text?: string };
function Catches({ channel }: { channel: string }) {
  const [hits, setHits] = useState<Catch[]>([]);
  const [status, setStatus] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    async function refresh() {
      setStatus(revision ? "Refreshing matches…" : "Loading matches…");
      try {
        const { client } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
        try {
          client.connect();
          const { data } = await client.rpc("chat:catches", { channel });
          if (!live) return;
          setHits(data);
          setStatus(data.length ? "" : "No matches in the past day.");
        } finally {
          client.disconnect();
        }
      } catch {
        if (live) setStatus("Could not load matches. Try again.");
      }
    }
    void refresh();
    return () => {
      live = false;
    };
  }, [channel, revision]);
  return (
    <section>
      <h2>Log-only matches</h2>
      <p>
        Last ten per rule in the past day. <a href="/moderate">Change screening rules</a>
      </p>
      <button className="btn" type="button" onClick={() => setRevision(revision + 1)}>
        Refresh matches
      </button>
      <p role="status">{status}</p>
      {Object.entries(Object.groupBy(hits, (hit) => hit.rule)).map(([rule, rows]) => (
        <div key={rule}>
          <h3>{rule}</h3>
          <ul>
            {rows?.map((hit) => (
              <li key={hit.id}>
                {new Date(hit.at_ms).toLocaleString()} · {hit.user} —{" "}
                {hit.text ?? "Text unavailable"}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
