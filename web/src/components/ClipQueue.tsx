import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { playRecording } from "../../player/recording.ts";
import { api, messageOf } from "../account-api.ts";
import { clipID } from "../clips.ts";
import { formatDuration } from "../past.ts";
import { watchQuery } from "../watch-url.ts";

interface Item {
  id: number;
  kind: "youtube" | "twitch" | "clip" | "recording";
  url: string;
  title: string;
  submitter: string;
  seconds?: number;
  votes: number;
  approved: boolean;
  playing: boolean;
}

const path = "/api/me/cliproom/items";
const sources = {
  youtube: "YouTube",
  twitch: "Twitch",
  clip: "Zaal clip",
  recording: "Zaal recording",
};

function Playback({ item }: { item: Item }) {
  const holder = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const { kind, url } = item;
  useEffect(() => {
    const container = holder.current;
    if (!container) return;
    const source = new URL(url);
    const q = new URLSearchParams(watchQuery(source.pathname, source.search));
    const clip = kind === "clip";
    const video = document.createElement("video");
    video.controls = true;
    const playback = playRecording(container, video, {
      playlist: clip
        ? `/api/clips/${encodeURIComponent(clipID(source.pathname, source.search))}/index.m3u8`
        : `/api/vods/${q.get("broadcast")}/${q.get("recording")}/index.m3u8`,
      start: clip ? undefined : Number(q.get("t")),
      sound: null,
      onProgress() {},
      onSound() {},
      onError() {
        setFailed(true);
      },
    });
    return playback.close;
  }, [kind, url]);

  if (kind === "youtube" || kind === "twitch") {
    const source = new URL(url);
    const src =
      kind === "youtube"
        ? `https://www.youtube-nocookie.com/embed/${source.searchParams.get("v")}?autoplay=1`
        : `https://clips.twitch.tv/embed?${new URLSearchParams({ clip: source.pathname.slice(1), parent: location.hostname, autoplay: "true" })}`;
    return (
      <iframe
        src={src}
        title={`${sources[kind]} player`}
        allow="autoplay; fullscreen"
        referrerPolicy="strict-origin"
      />
    );
  }
  return (
    <>
      <div ref={holder} />
      {failed && <p role="alert">This video is unavailable.</p>}
    </>
  );
}

export function ClipQueue() {
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState<number>();
  const queues = useRef<HTMLDivElement>(null);
  const focusAfterEdit = useRef<number | undefined>(undefined);
  const pending = items.filter((i) => !i.approved);
  const approved = items.filter((i) => i.approved);
  const showing = approved.find((i) => i.playing);

  useEffect(() => {
    if (busy) return;
    let stopped = false;
    let timer: number;
    async function refresh() {
      try {
        const latest = await api<Item[]>("GET", path);
        if (stopped) return;
        setItems(latest);
        setOffline(false);
      } catch {
        if (!stopped) setOffline(true);
      }
      if (!stopped) timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [busy]);

  // Approval moves a row between lists. Removal and moving to the boundary
  // can also take away the focused button. Keep Tab inside the queue.
  useLayoutEffect(() => {
    const index = focusAfterEdit.current;
    focusAfterEdit.current = undefined;
    if (index === undefined || document.activeElement !== document.body) return;
    const id = (items[index] ?? items.at(-1))?.id;
    const row = queues.current?.querySelector<HTMLElement>(`[data-item="${id}"]`);
    (row ?? queues.current)?.focus();
  }, [items]);

  async function change(id: number, action: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await api<Item[]>("POST", path, { id, action });
      const target = next.findIndex((item) => item.id === id);
      focusAfterEdit.current = target >= 0 ? target : items.findIndex((item) => item.id === id);
      setItems(next);
      if (action === "play") setStarted(id);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  function queue(label: string, rows: Item[]) {
    return (
      <div>
        <h3>
          {label} ({rows.length})
        </h3>
        <ul aria-label={label}>
          {rows.map((item, index) => {
            const button = (action: string, text: string, disabled = false) => (
              <button
                type="button"
                className="btn"
                disabled={disabled}
                aria-disabled={busy || disabled}
                onClick={() => void change(item.id, action)}
              >
                {text}
              </button>
            );
            return (
              <li key={item.id} data-item={item.id} tabIndex={-1} aria-current={item.playing}>
                <strong>{item.title || item.url}</strong>
                <div>
                  {sources[item.kind]} ·{" "}
                  {item.seconds ? formatDuration(item.seconds * 1000) : "Length unavailable"} · @
                  {item.submitter} · {item.votes} {item.votes === 1 ? "vote" : "votes"}
                </div>
                {item.kind === "recording" && (
                  <div>
                    Starts at{" "}
                    {formatDuration(Number(new URL(item.url).searchParams.get("t")) * 1000)}
                  </div>
                )}
                <div className="clip-actions">
                  {item.approved ? (
                    <>
                      {button("play", "Play", item.playing && started === item.id)}
                      {button("skip", "Skip")}
                      {button("up", "Move up", index === 0)}
                      {button("down", "Move down", index === rows.length - 1)}
                    </>
                  ) : (
                    <>
                      {button("approve", "Approve")}
                      {button("reject", "Reject")}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <>
      {offline && <p role="alert">Could not refresh the clip queue.</p>}
      {error && <p role="alert">{error}</p>}
      {showing && (
        <>
          <h3 aria-live="polite">
            Now showing · {showing.title || showing.url} · @{showing.submitter}
          </h3>
          {started === showing.id && <Playback key={showing.id} item={showing} />}
        </>
      )}
      <div ref={queues} tabIndex={-1} className="clip-queues" aria-busy={busy}>
        {queue("Pending", pending)}
        {queue("Approved", approved)}
      </div>
    </>
  );
}
