import { type FormEvent, useEffect, useState } from "react";
import { useBlocker } from "react-router";
import { api, messageOf } from "../account-api.ts";
import {
  type AlertKind,
  type AlertSetting,
  type AlertVariant,
  alertAmounts,
  defaultStyle,
  type AlertSettings as Settings,
} from "../alert-settings.ts";
import { AlertFields } from "./AlertFields.tsx";
import { AlertPreview } from "./AlertPreview.tsx";
import { AlertStyleFields } from "./AlertStyleFields.tsx";
import { AlertList, type Selected, VariantRules } from "./AlertVariants.tsx";
import { CopyField } from "./CopyField.tsx";

const path = "/api/channel/alerts";

// Each type's name, the wording an empty message gives, and what its placeholders say.
const types: Record<AlertKind, { label: string; standard: string; hint: string }> = {
  follow: { label: "New follower", standard: "{name} followed", hint: "{name} is the follower." },
  raid: {
    label: "Incoming raid",
    standard: "Raid from {name} with {amount} viewers",
    hint: "{name} is the raiding channel, {amount} its viewers.",
  },
  redemption: {
    label: "Reward redemption",
    standard: "{name} redeemed the reward’s title",
    hint: "{name} is the viewer, {amount} the reward’s cost.",
  },
  clip: { label: "New clip", standard: "New clip", hint: "" },
  poll: {
    label: "Poll result",
    standard: "{name} won the poll with {amount} votes",
    hint: "{name} is the winning choice, {amount} its votes.",
  },
  goal: {
    label: "Goal reached",
    standard: "Goal of {amount} reached",
    hint: "{amount} is the goal’s target.",
  },
};

// A file's address comes with its name, and a removed one is left empty: names are enough.
const written = (settings: Settings) =>
  JSON.stringify(settings, (key, value) => (key.endsWith("_url") ? undefined : value));

/** Asks before the page is left with unsaved changes. A change of section keeps them. */
function useAskBeforeLeaving(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [dirty]);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (confirm("Leave without saving your alert changes?")) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
}

/** What the paired alerts source shows for each type of event: variants, preview and style. */
export function AlertSettings() {
  const [settings, setSettings] = useState<Settings>();
  const [saved, setSaved] = useState<Settings>();
  const [selected, setSelected] = useState<Selected>({ kind: "follow" });
  const [message, setMessage] = useState("Loading alert settings…");
  const [busy, setBusy] = useState(false);
  const dirty = !!settings && !!saved && written(settings) !== written(saved);
  useAskBeforeLeaving(dirty);
  useEffect(() => {
    void api<{ alerts?: Settings }>("GET", path).then(
      (data) => {
        setSettings(data.alerts);
        setSaved(data.alerts);
        setMessage(data.alerts ? "" : "Could not load alert settings. Reload to retry.");
      },
      () => setMessage("Could not load alert settings. Reload to retry."),
    );
  }, []);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings || busy) return;
    setBusy(true);
    setMessage("Saving…");
    try {
      const answer = await api<{ alerts: Settings }>("PUT", path, { alerts: settings });
      setSettings(answer.alerts);
      setSaved(answer.alerts);
      setMessage("Alert settings saved.");
    } catch (error) {
      setMessage(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  function editor(settings: Settings) {
    const { kind } = selected;
    const { label, standard, hint } = types[kind];
    const setting = settings[kind];
    const variants = setting.variants ?? [];
    const index = variants.findIndex((v) => v.id === selected.id);
    // None when the standard alert is chosen, or the chosen variant was discarded.
    const variant: AlertVariant | undefined = variants[index];
    const look = variant ?? setting;
    const name = variant ? `${label} variant ${index + 1}` : label;
    // An upload ends after later edits, so build on the settings of that moment.
    const update = (change: (now: AlertSetting) => AlertSetting) =>
      setSettings((now) => now && { ...now, [kind]: change(now[kind]) });
    const list = (change: (now: AlertVariant[]) => AlertVariant[]) =>
      update((now) => ({ ...now, variants: change(now.variants ?? []) }));
    const id = variant?.id;
    const change = (part: Partial<AlertVariant>) =>
      id
        ? list((now) => now.map((v) => (v.id === id ? { ...v, ...part } : v)))
        : update((now) => ({ ...now, ...part }));
    return (
      <form onSubmit={save}>
        <fieldset className="alert-columns" disabled={busy}>
          <AlertList
            labels={types}
            settings={settings}
            selected={{ kind, id }}
            onSelect={setSelected}
            onChange={update}
          />
          <AlertPreview kind={kind} look={look} minimum={variant?.min_amount ?? 0} />
          <fieldset key={`${kind}/${id}`}>
            <legend>{name}</legend>
            {variant && (
              <VariantRules
                variant={variant}
                number={index + 1}
                amount={alertAmounts[kind]}
                randomize={setting.randomize}
                count={variants.length}
                onChange={change}
                onMove={(by) =>
                  list((now) => {
                    const next = [...now];
                    next.splice(index + by, 0, ...next.splice(index, 1));
                    return next;
                  })
                }
                onRemove={() => {
                  list((now) => now.filter((v) => v.id !== id));
                  setSelected({ kind });
                }}
              />
            )}
            <AlertFields
              name={name}
              look={look}
              standard={standard}
              hint={hint}
              onChange={change}
            />
            <AlertStyleFields
              style={look.style ?? defaultStyle}
              onChange={(style) => change({ style })}
            />
          </fieldset>
        </fieldset>
        <div className="actions">
          <button className="btn fill" type="submit" disabled={busy || !dirty}>
            Save alert settings
          </button>
          <button
            className="btn"
            type="button"
            disabled={busy || !dirty}
            onClick={() => {
              setSettings(saved);
              setMessage("Changes discarded.");
            }}
          >
            Discard changes
          </button>
          {dirty && <span className="quiet">Unsaved changes</span>}
        </div>
      </form>
    );
  }

  return (
    <section aria-labelledby="alert-settings" className="alert-editor">
      <h2 id="alert-settings">Alert settings</h2>
      <p className="quiet">
        These change your paired alerts source. Leave a message blank for the standard wording. An
        image is a PNG, GIF or WebP up to 2 MB; a sound is an MP3 or Ogg up to 1 MB and 15 seconds,
        and stops when its alert leaves.
      </p>
      {settings && editor(settings)}
      <p role="status">{message}</p>
      <CopyField
        label="Browser source address"
        value={new URL("/alerts.html", location.origin).href}
      />
    </section>
  );
}
