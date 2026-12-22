// A channel's moderation settings in three cards, with presets and Set to default. The streamer
// gets every setting; a moderator gets the chat modes, which is all the server lets them change.
// Nothing here has a setting of its own: each value is read from and saved to where it already
// lives, one call at a time, so the audit log records each as before.

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  DELAY_MODES,
  followerChoices,
  followerLabel,
  MAX_FOLLOWER_SECONDS,
  slowLabel,
} from "../../chat/modes.ts";
import { api } from "../account-api.ts";
import {
  ACCEPTS,
  ACTIONS,
  type Accept,
  type Action,
  CARDS,
  type CardId,
  cardState,
  cardValues,
  changes,
  DEFAULTS,
  FOLLOWERS_OFF,
  fromRules,
  type Lists,
  matchingPreset,
  mergeRules,
  PRESETS,
  type PresetId,
  plan,
  type Rules,
  SETTINGS,
  type Step,
  sameList,
  summary,
  type Values,
  VERIFIED,
  type VerifiedWho,
} from "../moderation-settings.ts";
import { ScreeningTest, screening } from "./Screening.tsx";
import { useChatModes } from "./useChatModes.ts";
// The console is not a desk page, so it brings the desk's card styles itself.
import "../styles/sections.css";
import "../styles/desk.css";

const raidPath = "/api/channel/raid";
/** Chat calls reject with a plain object, not an Error. */
const reason = (error: unknown) => (error as Error).message;
const CARD_IDS = Object.keys(CARDS) as CardId[];
/** Raid mode reports these on top of what is saved, so saving them cannot trust what they read. */
const RAID_FLOOR = ["followers", "slow"] as const;

/** Where a result is shown: by the presets, or in a card. */
type Place = CardId | "presets";

export function ModerationSettings({ channel, owner }: { channel: string; owner: boolean }) {
  const chat = useChatModes(channel, true);
  const [rules, setRules] = useState<Rules>();
  const [rulesProblem, setRulesProblem] = useState("");
  const [accept, setAccept] = useState<Accept>();
  const [acceptProblem, setAcceptProblem] = useState("");
  // A new key drops a test result that the rules just saved may have changed.
  const [saves, setSaves] = useState(0);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Partial<Values>>({});
  const [draftLists, setDraftLists] = useState<Partial<Lists>>({});
  const [open, setOpen] = useState<Record<CardId, boolean>>({
    // A moderator comes to the console to flip a mode, so theirs start open.
    who: !owner,
    filtering: !owner,
    protection: !owner,
  });
  const [asked, setAsked] = useState<{ place: Place; preset?: PresetId }>();
  const [report, setReport] = useState<{ place: Place; text: string }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const statuses = useRef(new Map<Place, HTMLElement>());

  const readRules = useCallback(async () => {
    try {
      setRules((await screening(channel)) ?? {});
      setRulesProblem("");
    } catch (error) {
      setRulesProblem(reason(error));
    }
  }, [channel]);
  const readAccept = useCallback(async () => {
    try {
      const { accept: value } = await api<{ accept?: string }>("GET", raidPath);
      if (value && value in ACCEPTS) setAccept(value as Accept);
      setAcceptProblem("");
    } catch (error) {
      setAcceptProblem(reason(error));
    }
  }, []);
  useEffect(() => {
    if (!owner) return;
    void readRules();
    void readAccept();
  }, [owner, readRules, readAccept]);

  const modes = chat.modes;
  const saved = rules && fromRules(rules);
  const current: Partial<Values> = {
    ...(modes && {
      followers: modes.followersOnly ? modes.followersSeconds : FOLLOWERS_OFF,
      slow: modes.slowSeconds,
      emoteOnly: modes.emoteOnly,
      holdLinks: modes.holdLinks,
      delay: modes.delaySeconds,
    }),
    ...saved?.values,
    ...(accept && { raidAccept: accept }),
  };
  const view = { ...current, ...draft };
  const raiding = !!modes && modes.raidUntil > Date.now();
  const force = raiding ? RAID_FLOOR : [];
  const changedLists: Partial<Lists> = {};
  for (const key of ["terms", "permitted"] as const) {
    const text = draftLists[key];
    if (saved && text !== undefined && !sameList(text, saved.lists[key])) changedLists[key] = text;
  }

  /** Saves what differs between the channel and `target`, and says what was and was not saved. */
  async function save(place: Place, target: Partial<Values>, lists: Partial<Lists>) {
    setBusy(true);
    setReport(undefined);
    const done: string[] = [];
    const failed: string[] = [];
    let text = "";
    try {
      // Read the rules again, so a change made elsewhere since the page loaded is kept.
      const fresh = rules ? await screening(channel) : undefined;
      const now = { ...current, ...(fresh && fromRules(fresh).values) };
      for (const step of plan(now, target, lists, force)) {
        try {
          await apply(step, fresh);
          done.push(...step.labels);
        } catch (error) {
          failed.push(`${step.labels.join(", ")} (${reason(error)})`);
        }
      }
    } catch (error) {
      text = `Nothing was saved: ${reason(error)}.`;
    }
    if (failed.length) {
      // Show what the channel has now.
      if (owner) await Promise.all([readRules(), readAccept()]);
      text = `${done.length ? `Saved: ${done.join(", ")}.` : "Nothing was saved."} Could not save: ${failed.join("; ")}.`;
    } else if (!text) {
      const keys = Object.keys(target) as (keyof Values)[];
      setDraft((old) => without(old, keys));
      setDraftLists((old) => without(old, Object.keys(lists) as (keyof Lists)[]));
      text = done.length ? `Saved: ${done.join(", ")}.` : "Nothing needed to change.";
    }
    setReport({ place, text });
    setBusy(false);
  }

  async function apply(step: Step, fresh: Rules | undefined) {
    if (step.kind === "mode") return chat.act(step.method, step.args);
    if (step.kind === "raids") {
      await api("PUT", `${raidPath}/settings/${step.accept}`);
      return setAccept(step.accept);
    }
    if (!fresh) throw new Error("the screening rules could not be read");
    const next = mergeRules(fresh, step.patch, step.lists);
    await screening(channel, next);
    setRules(next);
    setSaves((count) => count + 1);
  }

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setReport(undefined);
    setDraft((old) => ({ ...old, [key]: value }));
  };

  function ask(place: Place, button: HTMLButtonElement, preset?: PresetId) {
    trigger.current = button;
    setReport(undefined);
    setAsked({ place, preset });
  }

  /** What a preset, or Set to default on one card, would change, with the way to go ahead. */
  function preview(place: Place) {
    if (asked?.place !== place) return null;
    const preset = asked.preset && PRESETS[asked.preset];
    const target = preset ? preset.values : cardValues(place as CardId, DEFAULTS);
    const title = preset
      ? `Apply the ${preset.label} preset`
      : `Set ${CARDS[place as CardId]} to default`;
    const listed = changes(current, target);
    // What raid mode makes read as already there is saved all the same, so it is listed too.
    const hidden = SETTINGS.filter(
      (setting) =>
        force.some((key) => key === setting.keys[0] && target[key] !== undefined) &&
        !listed.some((change) => change.label === setting.label),
    );
    return (
      <Preview
        key={title}
        title={title}
        busy={busy}
        empty={plan(current, target, {}, force).length === 0}
        onCancel={() => {
          setAsked(undefined);
          trigger.current?.focus();
        }}
        onApply={async () => {
          await save(place, target, {});
          setAsked(undefined);
          statuses.current.get(place)?.focus();
        }}
      >
        {preset && <p>{preset.about}</p>}
        <ul>
          {listed.map((change) => (
            <li key={change.label}>
              {change.label}: {change.from} → {change.to}
            </li>
          ))}
          {hidden.map((setting) => (
            <li key={setting.label}>
              {setting.label}: saved as {setting.show({ ...(current as Values), ...target })}
            </li>
          ))}
        </ul>
        {preset && (
          <p>
            Your blocked and permitted terms, moderators, VIPs and bans stay as they are. Raid mode
            is not started.
          </p>
        )}
        {rulesProblem && <p>The screening rules could not be read, so they are left alone.</p>}
      </Preview>
    );
  }

  const status = (place: Place) => (
    // Not role="status": the console's own status line is the page's one, and these are results.
    <p
      className="mod-status"
      aria-live="polite"
      tabIndex={-1}
      ref={(element) => {
        if (element) statuses.current.set(place, element);
        else statuses.current.delete(place);
      }}
    >
      {report?.place === place && report.text}
    </p>
  );

  const number = (
    key: "verifiedDays" | "slow" | "rateMax" | "repeatsMax" | "mentionsMax" | RaidNumber,
    label: string,
    min: number,
    max: number,
  ) =>
    view[key] !== undefined && (
      <label>
        {label}
        <input
          type="number"
          min={min}
          max={max}
          required
          value={Number.isNaN(view[key]) ? "" : view[key]}
          onChange={(event) => set(key, event.target.valueAsNumber)}
        />
      </label>
    );

  const actionOptions = Object.entries(ACTIONS).map(([value, text]) => (
    <option key={value} value={value}>
      {text}
    </option>
  ));

  const action = (key: ActionKey, ariaLabel?: string) =>
    view[key] !== undefined && (
      <select
        aria-label={ariaLabel}
        value={view[key]}
        onChange={(event) => set(key, event.target.value as Action)}
      >
        {actionOptions}
      </select>
    );

  const filter = (key: ActionKey, label: string) =>
    view[key] !== undefined && (
      <label>
        {label}
        <select value={view[key]} onChange={(event) => set(key, event.target.value as Action)}>
          {actionOptions}
        </select>
      </label>
    );

  const flag = (key: "emoteOnly" | "holdLinks", label: string) =>
    view[key] !== undefined && (
      <label>
        <input
          type="checkbox"
          checked={view[key]}
          onChange={(event) => set(key, event.target.checked)}
        />
        {label}
      </label>
    );

  const list = (key: keyof Lists, label: string) =>
    saved && (
      <label>
        {label}
        <textarea
          rows={5}
          value={draftLists[key] ?? saved.lists[key]}
          onChange={(event) => {
            setReport(undefined);
            setDraftLists((old) => ({ ...old, [key]: event.target.value }));
          }}
        />
      </label>
    );

  const fields: Record<CardId, () => ReactNode> = {
    who: () => (
      <>
        {view.followers !== undefined && (
          <label>
            Followers-only
            <select
              value={view.followers}
              onChange={(event) => set("followers", Number(event.target.value))}
            >
              <option value={FOLLOWERS_OFF}>Off</option>
              {followerChoices(Math.min(view.followers, MAX_FOLLOWER_SECONDS)).map((seconds) => (
                <option key={seconds} value={seconds}>
                  {followerLabel(seconds)}
                </option>
              ))}
            </select>
          </label>
        )}
        {view.verified !== undefined && (
          <>
            <p>
              Ask chatters to have confirmed their email address before they send. You, your
              moderators, your VIPs and admins are never asked. A refused chatter is told why and
              offered a new confirmation link.
            </p>
            <label>
              Who must have a confirmed email
              <select
                value={view.verified}
                onChange={(event) => set("verified", event.target.value as VerifiedWho)}
              >
                {Object.entries(VERIFIED).map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {number("verifiedDays", "Account age in days, for younger accounts", 1, 90)}
        {number("slow", "Slow mode, seconds (0 is off)", 0, 600)}
      </>
    ),
    filtering: () => (
      <>
        {flag("emoteOnly", "Emote-only chat")}
        {flag("holdLinks", "Hold links for review")}
        {saved && (
          <>
            <p>
              The first enforcing rule wins. Capitals means at least 8 in 10 cased letters are
              uppercase, with at least 10 cased letters. Time-outs last 10 minutes. Moderators
              review held messages.
            </p>
            {list("terms", "Words or phrases, one per line (up to 50)")}
            {list("permitted", "Permitted terms, one per line (up to 500)")}
            <p>A blocked term inside a permitted term passes. The other rules still apply.</p>
            {filter("blocked", "Blocked terms")}
            {filter("links", "Links")}
            {filter("capitals", "Capitals")}
            <h3>Spam limits</h3>
            <p>
              Each limit applies per viewer. The first enforcing limit wins. See all log-only
              matches under <a href="/desk#raids">Raids and screening</a>.
            </p>
            {(
              [
                ["rate", "Messages per 10 seconds"],
                ["repeats", "Identical messages per 10 seconds"],
                ["mentions", "Mentions per message"],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="field-row">
                {number(`${key}Max`, label, 1, 100)}
                {action(key, `${label} action`)}
              </div>
            ))}
          </>
        )}
      </>
    ),
    protection: () => (
      <>
        {view.raidThreshold !== undefined && (
          <>
            <h3>Raid mode</h3>
            <p>
              Count distinct first-time chatters and accounts under a day old. Above the threshold,
              chat requires a follow and a day-old account, with at least ten seconds between
              messages. Moderators can also use /raidmode and /raidmode off.
            </p>
          </>
        )}
        {number(
          "raidThreshold",
          "New chatters per minute (0 disables automatic protection)",
          0,
          10000,
        )}
        {number("raidSeconds", "Protection duration in seconds", 1, 86400)}
        {view.delay !== undefined && (
          <label>
            Chat delay
            <select
              value={view.delay}
              onChange={(event) => set("delay", Number(event.target.value))}
            >
              {DELAY_MODES.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {slowLabel(seconds)}
                </option>
              ))}
            </select>
          </label>
        )}
        {view.raidAccept !== undefined && (
          <label>
            Accept raids from
            <select
              value={view.raidAccept}
              onChange={(event) => set("raidAccept", event.target.value as Accept)}
            >
              {Object.entries(ACCEPTS).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        )}
      </>
    ),
  };

  // Presets wait for every read to answer, so the preview lists all they would change.
  const ready = !!modes && !!(rules || rulesProblem) && !!(accept || acceptProblem);
  const preset = modes && rules && accept ? matchingPreset(current) : undefined;
  const allOpen = CARD_IDS.every((card) => open[card]);

  return (
    <div className="producer mod-settings" data-moderator={!owner || undefined}>
      {chat.problem && <p role="alert">{chat.problem}</p>}
      {rulesProblem && <p role="alert">Screening rules: {rulesProblem}</p>}
      {acceptProblem && <p role="alert">Raid settings: {acceptProblem}</p>}
      {raiding && modes && (
        <p>
          Raid mode is on until {new Date(modes.raidUntil).toLocaleTimeString()}. It adds
          followers-only and slow mode on top of your settings, and the values here include that.
        </p>
      )}
      {owner && (
        <section aria-labelledby="mod-presets">
          <h2 id="mod-presets">Presets</h2>
          {modes && rules && accept && <p>Current: {preset ? PRESETS[preset].label : "Custom"}</p>}
          <div>
            {(Object.keys(PRESETS) as PresetId[]).map((id) => (
              <button
                key={id}
                type="button"
                className="btn"
                disabled={!ready}
                onClick={(event) => ask("presets", event.currentTarget, id)}
              >
                {PRESETS[id].label}
              </button>
            ))}
          </div>
          {preview("presets")}
          {status("presets")}
        </section>
      )}
      <button
        type="button"
        className="btn mod-all"
        aria-pressed={allOpen}
        onClick={() => setOpen({ who: !allOpen, filtering: !allOpen, protection: !allOpen })}
      >
        Show all advanced settings
      </button>
      {CARD_IDS.map((card) => {
        const state = cardState(card, current);
        // "Default" is only true once everything on the card has been read.
        const complete = SETTINGS.every(
          (s) => s.card !== card || s.keys.every((key) => current[key] !== undefined),
        );
        const sure = complete || state === "Custom";
        return (
          <section key={card} aria-labelledby={`mod-${card}`}>
            <div className="mod-head">
              <h2 id={`mod-${card}`}>{CARDS[card]}</h2>
              {sure && state && <span data-state={state}>{state}</span>}
            </div>
            {sure && <p>{summary(card, current)}</p>}
            <button
              type="button"
              className="btn"
              aria-describedby={`mod-${card}`}
              disabled={plan(current, cardValues(card, DEFAULTS), {}, force).length === 0}
              onClick={(event) => ask(card, event.currentTarget)}
            >
              Set to default
            </button>
            {preview(card)}
            <details
              open={open[card]}
              onToggle={(event) => {
                const next = event.currentTarget.open;
                setOpen((old) => (old[card] === next ? old : { ...old, [card]: next }));
              }}
            >
              <summary>Advanced settings</summary>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void save(
                    card,
                    cardValues(card, draft),
                    card === "filtering" ? changedLists : {},
                  );
                }}
              >
                <fieldset disabled={busy}>
                  {fields[card]()}
                  <button
                    type="submit"
                    className="btn"
                    disabled={
                      plan(
                        current,
                        cardValues(card, draft),
                        card === "filtering" ? changedLists : {},
                        force,
                      ).length === 0
                    }
                  >
                    Save changes
                  </button>
                </fieldset>
              </form>
              {card === "filtering" && saved && <ScreeningTest key={saves} channel={channel} />}
            </details>
            {status(card)}
          </section>
        );
      })}
    </div>
  );
}

type ActionKey = "blocked" | "links" | "capitals" | "rate" | "repeats" | "mentions";
type RaidNumber = "raidThreshold" | "raidSeconds";

function without<T extends object>(object: T, keys: readonly (keyof T)[]): T {
  const rest = { ...object };
  for (const key of keys) delete rest[key];
  return rest;
}

/** Says what is about to change and waits for a yes. Focus moves to it, so it is read out. */
function Preview({
  title,
  busy,
  empty,
  onApply,
  onCancel,
  children,
}: {
  title: string;
  busy: boolean;
  empty: boolean;
  onApply: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="mod-preview">
      <h3 ref={heading} tabIndex={-1}>
        {title}
      </h3>
      {empty ? <p>Nothing would change.</p> : children}
      <button type="button" className="btn" disabled={busy || empty} onClick={onApply}>
        Apply
      </button>
      <button type="button" className="btn" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
