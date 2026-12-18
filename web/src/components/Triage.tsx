import { UnauthorizedError } from "centrifuge";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, fields, messageOf } from "../account-api.ts";
import { channelEvents, type EventGrant } from "../channel-events.ts";
import { chatConfig } from "../config.ts";

export function triagePath(channel: string) {
  return `/api/channels/${encodeURIComponent(channel)}/triage`;
}

interface Queue {
  items: {
    id: string;
    title: string;
    url: string;
    kind: string;
    submitter: string;
    submitted_at: string;
  }[];
  segments: string[];
}

function denied(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status ?? 0);
}

export function Triage({ channel }: { channel: string }) {
  const path = triagePath(channel);
  const [queue, setQueue] = useState<Queue>();
  const [busy, setBusy] = useState(false);
  const [status, show] = useState("");
  const [live, setLive] = useState(false);
  const version = useRef(0);
  const list = useRef<HTMLUListElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);

  const [focusIndex, setFocusIndex] = useState<number>();
  useEffect(() => {
    if (focusIndex === undefined) return;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>("button:first-of-type");
    (buttons?.[Math.min(focusIndex, buttons.length - 1)] ?? refreshButton.current)?.focus();
    setFocusIndex(undefined);
  }, [focusIndex]);

  const clear = useCallback(() => {
    version.current++;
    setQueue(undefined);
    show("Triage access ended.");
  }, []);

  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const next = await api<Queue>("GET", path);
      if (request === version.current) setQueue(next);
    } catch (error) {
      if (request !== version.current) return;
      if (denied(error)) clear();
      else show("Could not load the queue. Try Refresh.");
    }
  }, [path, clear]);

  useEffect(() => {
    let stopped = false;
    let disconnect: (() => void) | undefined;
    async function grant() {
      try {
        return await api<EventGrant>("POST", `${path}/token`);
      } catch (error) {
        if (denied(error)) {
          if (!stopped) clear();
          throw new UnauthorizedError("Triage access ended.");
        }
        throw error;
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    void channelEvents(
      chatConfig(import.meta.env, "").gatewayUrl,
      (event) => {
        if (event.type === "deck.changed") void refresh();
      },
      grant,
    )
      .then((client) => {
        if (stopped) return;
        disconnect = () => client.disconnect();
        client.on("connected", () => {
          setLive(true);
          void refresh();
        });
        client.on("connecting", () => setLive(false));
        client.on("disconnected", () => setLive(false));
        client.connect();
      })
      .catch(() => {
        if (!stopped) setLive(false);
      });
    return () => {
      stopped = true;
      version.current++;
      window.removeEventListener("focus", refresh);
      disconnect?.();
    };
  }, [path, clear, refresh]);

  async function decide(form: HTMLFormElement | null, id: string, action: "approve" | "reject") {
    if (busy || !form) return;
    setBusy(true);
    const index = Array.from(list.current?.querySelectorAll("form") ?? []).indexOf(form);
    try {
      await api("PUT", `${path}/${id}`, { ...fields(form), action });
      show(action === "approve" ? "Approved." : "Rejected.");
      setQueue(
        (current) =>
          current && { ...current, items: current.items.filter((item) => item.id !== id) },
      );
      setFocusIndex(index);
      void refresh();
    } catch (error) {
      if (denied(error)) clear();
      else {
        show(messageOf(error));
        if (error instanceof ApiError && error.status === 409) void refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="console triage">
      <div>
        <h2>Triage for {channel}</h2>
        <p>
          Newest 100 submissions. With either decision button focused, press <kbd>A</kbd> to approve
          or <kbd>R</kbd> to reject. Your edits are saved with the decision.
        </p>
        <button type="button" ref={refreshButton} onClick={() => void refresh()}>
          Refresh queue
        </button>{" "}
        <span className="quiet">{live ? "Live updates on" : "Live updates offline"}</span>
        <p aria-live="polite">{status}</p>
        {queue?.items.length === 0 && <p>No pending links.</p>}
        <datalist id="segments">
          {queue?.segments.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <ul aria-label="Pending links" ref={list}>
          {queue?.items.map((item) => (
            <li key={item.id}>
              <strong>{item.title || item.kind}</strong> · {item.submitter} ·{" "}
              {new Date(item.submitted_at).toLocaleString()}
              <p>
                <bdi>
                  {/^https?:\/\//i.test(item.url) ? (
                    <a href={item.url} target="_blank" rel="noopener noreferrer">
                      {item.url}
                    </a>
                  ) : (
                    item.url
                  )}
                </bdi>
              </p>
              <form
                onSubmit={(event) => event.preventDefault()}
                onKeyDown={(event) => {
                  if (
                    !(event.target instanceof HTMLButtonElement) ||
                    event.altKey ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.repeat ||
                    event.nativeEvent.isComposing
                  )
                    return;
                  const key = event.key.toLowerCase();
                  if (key === "a" || key === "r") {
                    event.preventDefault();
                    void decide(event.currentTarget, item.id, key === "a" ? "approve" : "reject");
                  }
                }}
              >
                <label>
                  Notes
                  <input name="notes" maxLength={1000} />
                </label>
                <label>
                  Trigger warning
                  <input name="trigger_warning" maxLength={200} />
                </label>
                <label>
                  Segment
                  <input name="segment" list="segments" maxLength={80} />
                </label>
                <button
                  type="button"
                  aria-disabled={busy}
                  aria-keyshortcuts="A"
                  onClick={(event) => void decide(event.currentTarget.form, item.id, "approve")}
                >
                  Approve
                </button>
                <button
                  type="button"
                  aria-disabled={busy}
                  aria-keyshortcuts="R"
                  onClick={(event) => void decide(event.currentTarget.form, item.id, "reject")}
                >
                  Reject
                </button>
              </form>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
