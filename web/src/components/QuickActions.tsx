// The producer desk's strip of quick actions, which the streamer fills from a catalogue. An action
// that needs more than a press opens the desk's own card for it, under the strip.

import { useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { broadcastOf } from "../channel.ts";
import { createClip, MAX_LIVE_CLIP_MS } from "../clips.ts";
import {
  ACTION_IDS,
  type ActionId,
  isToggle,
  loadActions,
  moveAction,
  QUICK_ACTIONS,
  saveActions,
  toggleArgs,
  toggleState,
} from "../quick-actions.ts";
import { Markers } from "./Markers.tsx";
import { Metadata } from "./Metadata.tsx";
import { PollDesk } from "./Polls.tsx";
import { Raids } from "./Raids.tsx";
import { useChatModes } from "./useChatModes.ts";
import "../styles/quick-actions.css";

type Card = "note" | "info" | "raid" | "poll";

const isCard = (id: ActionId): id is Card =>
  id === "note" || id === "info" || id === "raid" || id === "poll";

const store = () => localStorage;
// Stable, so the focus moves to the question once, not on every render.
const focus = (element: HTMLElement | null) => element?.focus();

interface Result {
  text?: string;
  error?: string;
  /** The page of a clip just made. */
  clip?: string;
}

export function QuickActions({ channel }: { channel: string }) {
  const [actions, setActions] = useState(() => loadActions(channel, store));
  const [card, setCard] = useState<Card>();
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState<ActionId[]>([]);
  const [result, setResult] = useState<Result>({});
  const broadcast = broadcastOf(channel);
  const chat = useChatModes(
    `chat:${broadcast}`,
    actions.some((id) => id === "clear" || isToggle(id)),
  );
  // Raid mode ends by itself; the toggle must not stay on if the server's notice is missed.
  const [now, setNow] = useState(Date.now);
  const raidUntil = chat.modes?.raidUntil ?? 0;
  useEffect(() => {
    setNow(Date.now());
    const left = raidUntil - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), left);
    return () => clearTimeout(timer);
  }, [raidUntil]);

  function choose(next: ActionId[]) {
    setActions(next);
    saveActions(channel, next, store);
    if (card && !next.includes(card)) setCard(undefined);
    if (!next.includes("clear")) setClearing(false);
  }

  async function run(id: ActionId, work: () => Promise<Result>) {
    setBusy((old) => [...old, id]);
    setResult({});
    try {
      setResult(await work());
    } catch (failure) {
      setResult({ error: `${QUICK_ACTIONS[id]}: ${messageOf(failure)}` });
    } finally {
      setBusy((old) => old.filter((other) => other !== id));
    }
  }

  function press(id: ActionId) {
    if (isCard(id)) return setCard(card === id ? undefined : id);
    if (id === "clear") return setClearing(true);
    void run(id, async () => {
      if (id === "marker") {
        await api("POST", "/api/channel/markers", { channel, description: "" });
        return { text: "Marker added." };
      }
      if (id === "clip") {
        // The recorder may lag a little; controld waits for the moment of the press.
        const clip = await createClip({
          broadcast,
          duration_ms: MAX_LIVE_CLIP_MS,
          at_ms: Date.now(),
        });
        return { text: "Clip made.", clip: clip.page };
      }
      if (!chat.modes) throw new Error("Chat modes are not known yet.");
      await chat.act(id, toggleArgs(id, chat.modes, Date.now()));
      return { text: `${QUICK_ACTIONS[id]} updated.` };
    });
  }

  return (
    <div className="quick-actions producer">
      <section aria-labelledby="quick-actions-title">
        <h2 id="quick-actions-title">Quick actions</h2>
        <div className="quick-actions-strip">
          {actions.map((id) => {
            const state = isToggle(id) && chat.modes ? toggleState(id, chat.modes, now) : undefined;
            return (
              <button
                key={id}
                type="button"
                className={state?.on ? "btn fill" : "btn"}
                aria-pressed={isToggle(id) ? (state?.on ?? false) : undefined}
                aria-expanded={isCard(id) ? card === id : undefined}
                disabled={busy.includes(id) || (isToggle(id) && !chat.modes)}
                onClick={() => press(id)}
              >
                {QUICK_ACTIONS[id]}
                {state && <span className="quick-actions-state">{state.text}</span>}
              </button>
            );
          })}
        </div>
        {actions.length === 0 && <p className="quiet">Add actions below to fill this strip.</p>}
        {clearing && (
          <fieldset>
            <legend>Clear chat for everyone? The overlay empties too.</legend>
            <button
              ref={focus}
              type="button"
              className="btn fill"
              onClick={() => {
                setClearing(false);
                void run("clear", async () => {
                  await chat.act("clear");
                  return { text: "Chat cleared." };
                });
              }}
            >
              Clear
            </button>
            <button type="button" className="btn" onClick={() => setClearing(false)}>
              Cancel
            </button>
          </fieldset>
        )}
        <p role="status">
          {result.text}
          {result.clip && (
            <>
              {" "}
              <a href={result.clip} target="_blank" rel="noreferrer">
                Open the clip
              </a>
            </>
          )}
        </p>
        {(result.error || chat.problem) && (
          <p role="alert" className="error">
            {result.error || chat.problem}
          </p>
        )}
        <Choose actions={actions} onChoose={choose} />
      </section>
      {card && (
        <div>
          {card === "note" && <Markers channel={channel} />}
          {card === "info" && <Metadata channel={channel} />}
          {card === "raid" && <Raids broadcast={broadcast} />}
          {card === "poll" && <PollDesk channel={channel} />}
        </div>
      )}
    </div>
  );
}

interface ChooseProps {
  actions: ActionId[];
  onChoose: (actions: ActionId[]) => void;
}

/** Adds, removes and orders the strip's actions. */
function Choose({ actions, onChoose }: ChooseProps) {
  const rest = ACTION_IDS.filter((id) => !actions.includes(id));
  return (
    <details>
      <summary>Edit quick actions</summary>
      <p className="quiet">Saved for your account in this browser.</p>
      <ol aria-label="In your strip">
        {actions.map((id, at) => (
          <li key={id}>
            <span>{QUICK_ACTIONS[id]}</span>
            <button
              type="button"
              className="btn"
              aria-label={`Move ${QUICK_ACTIONS[id]} earlier`}
              disabled={at === 0}
              onClick={() => onChoose(moveAction(actions, id, -1))}
            >
              ↑
            </button>
            <button
              type="button"
              className="btn"
              aria-label={`Move ${QUICK_ACTIONS[id]} later`}
              disabled={at === actions.length - 1}
              onClick={() => onChoose(moveAction(actions, id, 1))}
            >
              ↓
            </button>
            <button
              type="button"
              className="btn"
              aria-label={`Remove ${QUICK_ACTIONS[id]}`}
              onClick={() => onChoose(actions.filter((other) => other !== id))}
            >
              Remove
            </button>
          </li>
        ))}
      </ol>
      {rest.length > 0 && (
        <ul aria-label="Catalogue">
          {rest.map((id) => (
            <li key={id}>
              <span>{QUICK_ACTIONS[id]}</span>
              <button
                type="button"
                className="btn"
                aria-label={`Add ${QUICK_ACTIONS[id]} to the strip`}
                onClick={() => onChoose([...actions, id])}
              >
                Add
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
