// The editor's left column, which picks the alert to edit, and the rules that choose a variant.

import {
  type AlertKind,
  type AlertSetting,
  type AlertSettings,
  type AlertVariant,
  alertAmounts,
  alertKinds,
  maxAlertVariants,
  newVariant,
} from "../alert-settings.ts";

/** A type, and one of its variants or its standard alert. */
export interface Selected {
  kind: AlertKind;
  id?: string;
}

export function AlertList({
  labels,
  settings,
  selected,
  onSelect,
  onChange,
}: {
  labels: Record<AlertKind, { label: string }>;
  settings: AlertSettings;
  selected: Selected;
  onSelect: (selected: Selected) => void;
  /** Changes the selected type's setting. */
  onChange: (change: (now: AlertSetting) => AlertSetting) => void;
}) {
  const { kind, id } = selected;
  const setting = settings[kind];
  // A server without variants answers with none.
  const variants = setting.variants ?? [];
  const amount = alertAmounts[kind];
  function add() {
    const variant = newVariant(setting.style);
    onChange((now) => ({ ...now, variants: [...(now.variants ?? []), variant] }));
    onSelect({ kind, id: variant.id });
  }
  return (
    <div className="alert-list">
      <label>
        Event
        <select value={kind} onChange={(e) => onSelect({ kind: e.target.value as AlertKind })}>
          {alertKinds.map((k) => (
            <option key={k} value={k}>
              {labels[k].label}
              {settings[k].enabled ? "" : " (off)"}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={setting.enabled}
          onChange={(e) => {
            const enabled = e.target.checked;
            onChange((now) => ({ ...now, enabled }));
          }}
        />{" "}
        Show
      </label>
      <ul aria-label="Alerts">
        {[undefined, ...variants].map((variant, i) => (
          <li key={variant?.id ?? ""}>
            <button
              type="button"
              aria-pressed={variant?.id === id}
              onClick={() => onSelect({ kind, id: variant?.id })}
            >
              {variant ? `Variant ${i}` : "Standard"}
              {variant && amount && variant.min_amount > 0 && ` · ${variant.min_amount}+`}
              {variant && !variant.enabled && " · off"}
            </button>
          </li>
        ))}
      </ul>
      <button
        className="btn"
        type="button"
        disabled={variants.length >= maxAlertVariants}
        onClick={add}
      >
        Add variant
      </button>
      {variants.length > 0 && (
        <>
          <label>
            <input
              type="checkbox"
              checked={setting.randomize}
              onChange={(e) => {
                const randomize = e.target.checked;
                onChange((now) => ({ ...now, randomize }));
              }}
            />{" "}
            Randomize by weight
          </label>
          <p className="quiet">
            {setting.randomize
              ? "One of the matching variants is picked, the heavier ones more often."
              : "The first variant that matches is shown, so put the largest minimum first."}{" "}
            With none, the standard alert is shown.
          </p>
        </>
      )}
    </div>
  );
}

/** A variant's switch, condition, weight and place in the order. */
export function VariantRules({
  variant,
  number,
  amount,
  randomize,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  variant: AlertVariant;
  /** Its place, from 1. */
  number: number;
  /** What the type's amount is, or undefined for a type without one. */
  amount?: string;
  randomize: boolean;
  count: number;
  onChange: (part: Partial<AlertVariant>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={variant.enabled}
          onChange={(e) => onChange({ enabled: e.target.checked })}
        />{" "}
        On
      </label>
      {amount && (
        <label>
          Minimum {amount}
          <input
            type="number"
            required
            min={0}
            max={1_000_000_000}
            value={variant.min_amount}
            onChange={(e) => onChange({ min_amount: Number(e.target.value) })}
          />
        </label>
      )}
      {randomize && (
        <label>
          Weight
          <input
            type="number"
            required
            min={1}
            max={100}
            value={variant.weight || ""}
            onChange={(e) => onChange({ weight: Number(e.target.value) })}
          />
        </label>
      )}
      <div className="actions">
        <button className="btn" type="button" disabled={number === 1} onClick={() => onMove(-1)}>
          Move up
        </button>
        <button className="btn" type="button" disabled={number === count} onClick={() => onMove(1)}>
          Move down
        </button>
        <button className="btn" type="button" onClick={onRemove}>
          Remove variant
        </button>
      </div>
    </>
  );
}
