// The desk's activity feed: what happened on the channel, from the stored history with live events
// added on top. It can be popped out into a window of its own (/desk?popout=activity).

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type User } from "../account-api.ts";
import {
  type Category,
  categories,
  type Feed,
  historyPath,
  merge,
  readHidden,
  saveHidden,
  visible,
  when,
  withNewest,
  withOlder,
  wording,
} from "../activity.ts";
import type { ChannelEvent } from "../channel-events.ts";
import { channelOf } from "../emotes.ts";
import { ownsChannel } from "../sections.ts";
import { watchViewer } from "../viewer.ts";
import { useActivity } from "./useActivity.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";
import "../styles/sections.css";
import "../styles/desk.css";

interface Props {
  channel: string;
  /** Live events from the desk's connection, newest first. */
  live: ChannelEvent[];
  /** Whether that connection is up: history is read again when it comes back. */
  connected: boolean;
  status: string;
  /** In its own window there is nothing to pop out. */
  popped?: boolean;
}

const read = async (before?: number) =>
  (await api<{ events: ChannelEvent[] }>("GET", historyPath(before))).events;

export function ActivityFeed({ channel, live, connected, status, popped }: Props) {
  const [feed, setFeed] = useState<Feed>({ rows: [] });
  const [hidden, setHidden] = useState(() => readHidden(channel));
  const [error, attempt] = useAttempt();
  const loading = useRef(false);
  const list = useRef<HTMLElement>(null);
  const end = useRef<HTMLParagraphElement>(null);

  const newest = useCallback(
    () =>
      attempt(async () => {
        const page = await read();
        setFeed((feed) => withNewest(feed, page));
      }),
    [attempt],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a reconnect may have missed events.
  useEffect(() => void newest(), [newest, connected]);
  useEffect(() => setFeed((feed) => ({ ...feed, rows: merge(feed.rows, live) })), [live]);

  // Load older events when the end of the list is in view. A hidden desk section never is.
  useEffect(() => {
    const before = feed.rows.at(-1)?.at;
    if (!feed.more || error || before === undefined || !list.current || !end.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (loading.current || !entries.some((entry) => entry.isIntersecting)) return;
        loading.current = true;
        void attempt(async () => {
          const page = await read(before);
          setFeed((feed) => withOlder(feed, before, page));
        }).finally(() => {
          loading.current = false;
        });
      },
      { root: list.current },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [feed, error, attempt]);

  function show(category: Category, shown: boolean) {
    const next = shown ? hidden.filter((id) => id !== category) : [...hidden, category];
    setHidden(next);
    saveHidden(channel, next);
  }

  const rows = visible(feed.rows, hidden);
  return (
    <section className="activity" aria-labelledby="activity-title">
      <h2 id="activity-title">Activity</h2>
      <p role="status">{status}</p>
      <details className="activity-filter">
        <summary>Filter events</summary>
        <fieldset>
          <legend>Show</legend>
          <div className="activity-kinds">
            {categories.map(({ id, label }) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={!hidden.includes(id)}
                  onChange={(event) => show(id, event.target.checked)}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      </details>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs keyboard focus. */}
      <section className="activity-list" ref={list} tabIndex={0} aria-label="Events">
        <ul>
          {rows.map((event) => (
            <li key={event.id}>
              <time dateTime={new Date(event.at / 1000).toISOString()}>{when(event.at)}</time>{" "}
              {event.type === "clip" ? (
                <a href={`/clips/${event.value}`} target="_blank" rel="noreferrer">
                  {wording(event)}
                </a>
              ) : (
                wording(event)
              )}
            </li>
          ))}
        </ul>
        <p ref={end} className="quiet">
          {feed.more === false ? (rows.length ? "No older events." : "No events to show.") : ""}
          {feed.more ? "Loading older events…" : ""}
        </p>
      </section>
      <FormError message={error} />
      {error && (
        <button type="button" className="btn" onClick={() => void newest()}>
          Try again
        </button>
      )}
      {!popped && (
        <div className="desk-foot">
          <button
            type="button"
            className="btn"
            onClick={() =>
              window.open("/desk?popout=activity", "zaal-activity", "popup,width=420,height=720")
            }
          >
            Pop out
          </button>
        </div>
      )}
    </section>
  );
}

/** The popped-out window: the feed alone, without the site's header. */
export function ActivityWindow() {
  const [user, setUser] = useState<User | null>();
  useEffect(() => watchViewer(setUser), []);
  if (user === undefined) return <p>Checking access…</p>;
  if (!user || !ownsChannel(user.role))
    return (
      <p>
        <a href="/desk">Sign in as a channel owner</a> to see the activity feed.
      </p>
    );
  return <OwnFeed key={user.name} channel={channelOf(user.name)} />;
}

function OwnFeed({ channel }: { channel: string }) {
  const { events, connected, status } = useActivity();
  return (
    <div className="producer popped">
      <ActivityFeed channel={channel} live={events} connected={connected} status={status} popped />
    </div>
  );
}
