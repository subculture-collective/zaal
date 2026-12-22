// The producer desk's choice of what the channel page shows first, and which channels it
// suggests. It saves on its own, apart from the channel form.

import { useEffect, useState } from "react";
import { api } from "../account-api.ts";
import { broadcastOf } from "../channel.ts";
import {
  type ChannelHome,
  featuredPath,
  featureValue,
  parseChannelNames,
  parseFeature,
} from "../channel-home.ts";
import { type Clip, clipTitle } from "../clips.ts";
import { pastBroadcasts } from "../past.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

type Option = { value: string; label: string };
type Group = { label: string; options: Option[] };

/** The channel's own playlists, recordings and clips. A list that cannot be read is left empty. */
async function choices(channel: string): Promise<Group[]> {
  const broadcast = broadcastOf(channel);
  const clipsQuery = new URLSearchParams({
    channel: broadcast,
    sort: "recent",
    window: "all",
    limit: "50",
  });
  const [playlists, recordings, clips] = await Promise.all([
    api<{ playlists: { id: string; title: string; visibility: string; owner: boolean }[] }>(
      "GET",
      "/api/playlists",
    )
      .then(({ playlists }) =>
        playlists
          .filter((list) => list.owner && list.visibility !== "private")
          .map((list) => ({ value: `playlist:${list.id}`, label: list.title })),
      )
      .catch(() => []),
    pastBroadcasts(broadcast)
      .then((all = []) =>
        all.map((r) => ({
          value: `recording:${r.id}`,
          label: [r.title, r.started_at && new Date(r.started_at).toLocaleString()]
            .filter(Boolean)
            .join(" · "),
        })),
      )
      .catch(() => []),
    api<{ clips: Clip[] }>("GET", `/api/clips?${clipsQuery}`)
      .then(({ clips }) => clips.map((c) => ({ value: `clip:${c.id}`, label: clipTitle(c) })))
      .catch(() => []),
  ]);
  return [
    { label: "Playlists", options: playlists },
    { label: "Recordings", options: recordings },
    { label: "Clips", options: clips },
  ];
}

export function FeaturedSettings({ channel }: { channel: string }) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [value, setValue] = useState("");
  const [names, setNames] = useState("");
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState("");
  const [error, attempt] = useAttempt();
  const show = (home: ChannelHome) => {
    setValue(featureValue(home.featured));
    setNames(home.suggested.map((c) => c.name).join(", "));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `show` only sets state.
  useEffect(() => {
    let current = true;
    void attempt(async () => {
      const home = await api<ChannelHome>("GET", featuredPath(channel));
      if (!current) return;
      show(home);
      setReady(true);
    });
    void choices(channel).then((loaded) => current && setGroups(loaded));
    return () => {
      current = false;
    };
  }, [attempt, channel]);
  // A choice older than the lists reach must stay selected, or a save would drop it.
  const listed = groups.some((group) => group.options.some((o) => o.value === value));

  return (
    <section className="panel" aria-labelledby="featured-title">
      <h2 id="featured-title">Channel home</h2>
      <form
        className="channel-info-form"
        aria-label="Channel home"
        onSubmit={(event) => {
          event.preventDefault();
          setStatus("");
          void attempt(async () => {
            show(
              await api<ChannelHome>("PUT", featuredPath(channel), {
                featured: parseFeature(value),
                suggested: parseChannelNames(names),
              }),
            );
            setStatus("Saved");
          });
        }}
      >
        <label>
          Featured
          <select
            value={value}
            onChange={(event) => {
              setStatus("");
              setValue(event.currentTarget.value);
            }}
          >
            <option value="">Nothing</option>
            {value && !listed && <option value={value}>Your current choice</option>}
            {groups.map(
              (group) =>
                group.options.length > 0 && (
                  <optgroup key={group.label} label={group.label}>
                    {group.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                ),
            )}
          </select>
          <span className="hint">
            Shown first on your channel’s home tab. Private playlists cannot be featured.
          </span>
        </label>
        <label>
          Suggested channels
          <input
            value={names}
            onChange={(event) => {
              setStatus("");
              setNames(event.currentTarget.value);
            }}
          />
          <span className="hint">Up to 5 channel names, separated by commas or spaces.</span>
        </label>
        <div className="actions">
          {/* Saving before the current choice has loaded would clear it. */}
          <button className="btn fill" type="submit" disabled={!ready}>
            Save channel home
          </button>
          <span className="quiet" aria-live="polite">
            {status}
          </span>
        </div>
      </form>
      <FormError message={error} />
    </section>
  );
}
