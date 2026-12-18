import { type FormEvent, useEffect, useState } from "react";
import { api, type User } from "../account-api.ts";
import { tabsFor } from "../account-tabs.ts";
import { broadcastOf } from "../channel.ts";
import { type ChannelEvent, channelEvents } from "../channel-events.ts";
import { type ChannelInfo, infoPath } from "../channel-info.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import { subscribeDirectory } from "../directory-poll.ts";
import { channelOf } from "../emotes.ts";
import { watchViewer } from "../viewer.ts";
import { BroadcastSummaries } from "./BroadcastSummaries.tsx";
import { ClipRoom } from "./ClipRoom.tsx";
import { DeckAvailability } from "./DeckAvailability.tsx";
import { DeckPanel } from "./DeckPanel.tsx";
import { GiveawayDesk } from "./GiveawayDesk.tsx";
import { Goals } from "./Goals.tsx";
import { MixLayers } from "./MixLayers.tsx";
import { ObsControls } from "./ObsControls.tsx";
import { PointDesk } from "./PointDesk.tsx";
import { PollDesk } from "./Polls.tsx";
import { Predictions } from "./Predictions.tsx";
import { PresentationSettings } from "./PresentationSettings.tsx";
import { RaidStatus } from "./RaidStatus.tsx";
import { Raids } from "./Raids.tsx";
import { RewardDesk } from "./Rewards.tsx";
import { Shell } from "./Shell.tsx";
import { StreamCommands } from "./StreamCommands.tsx";
import "../styles/desk.css";

export function ProducerDesk() {
  const target = new URLSearchParams(location.search).get("predictions");
  const room = new URLSearchParams(location.search).get("channel")?.toLowerCase();
  const [user, setUser] = useState<User | null>();
  useEffect(() => watchViewer(setUser), []);
  return (
    <Shell>
      <h1>Producer desk</h1>
      {user === undefined ? (
        <p>Checking access…</p>
      ) : user && target ? (
        <div className="producer">
          <Predictions channel={target} mode="desk" />
        </div>
      ) : user && room && /^[a-z0-9_]{3,25}$/.test(room) && room !== channelOf(user.name) ? (
        <div className="producer">
          <DeckAvailability key={`availability-${user.name}`} channel={room} />
          <DeckPanel key={user.name} channel={room} />
          <StreamCommands channel={room} />
          <PointDesk channel={room} />
          <PollDesk channel={room} owner={false} />
        </div>
      ) : user && tabsFor(user.role).includes("channel") ? (
        <Desk streamer={user.role === "streamer"} key={user.name} channel={channelOf(user.name)} />
      ) : (
        <p>Sign in as a channel owner or administrator to use the desk.</p>
      )}
    </Shell>
  );
}

function Desk({ channel, streamer }: { channel: string; streamer: boolean }) {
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
    <>
      <h2>
        {channel} · {air}
      </h2>
      <RaidStatus channel={`chat:${broadcast}`} />
      <div className="producer">
        <ObsControls />
        <StreamCommands channel={channel} />
        <Metadata channel={channel} />
        <DeckAvailability channel={channel} />
        <DeckPanel channel={channel} ownerFeed={activity} />
        <ClipRoom />
        <Overlays broadcast={broadcast} />
        <Goals channel={channel} />
        <Predictions channel={channel} mode="desk" />
        <RewardDesk channel={channel} />
        <PointDesk channel={channel} />
        <PollDesk channel={channel} />
        <GiveawayDesk channel={channel} />
        <PresentationSettings />
        <MixLayers />
        {streamer && <Catches channel={`chat:${broadcast}`} />}
        <Raids broadcast={broadcast} />
        <Activity events={activity.events} status={activity.status} />
        <BroadcastSummaries broadcast={broadcast} />
      </div>
    </>
  );
}

function Metadata({ channel }: { channel: string }) {
  const path = infoPath(channel);
  const [info, setInfo] = useState<ChannelInfo>();
  const [message, setMessage] = useState("Loading stream details…");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void api<ChannelInfo>("GET", path).then(
      (data) => {
        setInfo(data);
        setMessage("");
      },
      () => setMessage("Could not load stream details. Reload to retry."),
    );
  }, [path]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!info || saving) return;
    setSaving(true);
    setMessage("Saving…");
    try {
      // PUT replaces the whole profile. Keep unrelated changes from the account page.
      const current = await api<ChannelInfo>("GET", path);
      setInfo(
        await api<ChannelInfo>("PUT", path, {
          ...current,
          title: info.title,
          category: info.category,
        }),
      );
      setMessage("Stream details saved.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <section>
      <h2>Stream details</h2>
      {info && (
        <form onSubmit={save}>
          <label>
            Stream title
            <input
              disabled={saving}
              maxLength={140}
              value={info.title}
              onChange={(e) => setInfo({ ...info, title: e.target.value })}
            />
          </label>
          <label>
            Category
            <input
              disabled={saving}
              maxLength={50}
              value={info.category}
              onChange={(e) => setInfo({ ...info, category: e.target.value })}
            />
          </label>
          <button className="btn" disabled={saving} type="submit">
            Save changes
          </button>
        </form>
      )}
      <p role="status">{message}</p>
    </section>
  );
}

function Overlays({ broadcast }: { broadcast: string }) {
  const chat = new URL("/overlay.html", location.origin);
  chat.searchParams.set("broadcast", broadcast);
  const [test, setTest] = useState(0);
  return (
    <section>
      <h2>Deck overlay</h2>
      <a href="/deck-overlay.html?setup=1" target="_blank" rel="noreferrer">
        Pair deck browser source
      </a>
      <p className="quiet">Add ?next=1 to the OBS URL to show the next approved title.</p>
      <h2>Chat overlay</h2>
      <label>
        Browser source URL
        <input readOnly value={chat.href} onFocus={(e) => e.target.select()} />
      </label>
      <p>
        <a href={chat.href} target="_blank" rel="noreferrer">
          Preview chat
        </a>
      </p>
      <button type="button" className="btn" onClick={() => setTest((n) => n + 1)}>
        Send test event
      </button>
      <p className="quiet">Sample events play here only. Viewers won’t see them.</p>
      {test > 0 && <iframe key={test} title="Test events" src="/overlay.html?demo=1" />}
    </section>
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
    <section className="panel">
      <h3>Log-only matches</h3>
      <p>
        Last ten per rule in the past day. <a href="/moderate.html">Change screening rules</a>
      </p>
      <button type="button" onClick={() => setRevision(revision + 1)}>
        Refresh matches
      </button>
      <p role="status">{status}</p>
      {Object.entries(Object.groupBy(hits, (hit) => hit.rule)).map(([rule, rows]) => (
        <div key={rule}>
          <h4>{rule}</h4>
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
