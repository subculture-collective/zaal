// A type's variants: other looks for larger raids or dearer rewards, or to take turns by chance.

import {
  type AlertSetting,
  type AlertVariant,
  maxAlertVariants,
  newVariant,
} from "../alert-settings.ts";
import { AlertFields } from "./AlertFields.tsx";

export function AlertVariants({
  name,
  amount,
  standard,
  hint,
  setting,
  onChange,
}: {
  name: string;
  /** What the type's amount is, or undefined for a type without one. */
  amount?: string;
  standard: string;
  hint: string;
  setting: AlertSetting;
  /** An upload ends after later edits, so a change is made to the setting of that moment. */
  onChange: (change: (now: AlertSetting) => AlertSetting) => void;
}) {
  // A server without variants answers with none.
  const variants = setting.variants ?? [];
  const list = (change: (now: AlertVariant[]) => AlertVariant[]) =>
    onChange((now) => ({ ...now, variants: change(now.variants ?? []) }));
  const move = (from: number, to: number) =>
    list((now) => {
      const next = [...now];
      next.splice(to, 0, ...next.splice(from, 1));
      return next;
    });
  return (
    <div className="alert-variants">
      {variants.length > 0 && (
        <>
          <p className="quiet">
            The first variant that matches is shown, so put the largest minimum first. With none,
            the alert above is shown.
          </p>
          <label>
            <input
              type="checkbox"
              checked={setting.randomize}
              onChange={(e) => {
                const randomize = e.target.checked;
                onChange((now) => ({ ...now, randomize }));
              }}
            />{" "}
            Randomize: pick among the matching variants by weight
          </label>
        </>
      )}
      {variants.map((variant, i) => {
        const title = `${name} variant ${i + 1}`;
        const change = (part: Partial<AlertVariant>) =>
          list((now) => now.map((v) => (v.id === variant.id ? { ...v, ...part } : v)));
        return (
          <fieldset key={variant.id}>
            <legend>Variant {i + 1}</legend>
            <label>
              <input
                type="checkbox"
                checked={variant.enabled}
                onChange={(e) => change({ enabled: e.target.checked })}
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
                  onChange={(e) => change({ min_amount: Number(e.target.value) })}
                />
              </label>
            )}
            {setting.randomize && (
              <label>
                Weight
                <input
                  type="number"
                  required
                  min={1}
                  max={100}
                  value={variant.weight || ""}
                  onChange={(e) => change({ weight: Number(e.target.value) })}
                />
              </label>
            )}
            <AlertFields
              name={title}
              look={variant}
              standard={standard}
              hint={hint}
              onChange={change}
            />
            <div className="actions">
              <button
                className="btn"
                type="button"
                disabled={i === 0}
                onClick={() => move(i, i - 1)}
              >
                Move up
              </button>
              <button
                className="btn"
                type="button"
                disabled={i === variants.length - 1}
                onClick={() => move(i, i + 1)}
              >
                Move down
              </button>
              <button
                className="btn"
                type="button"
                onClick={() => list((now) => now.filter((v) => v.id !== variant.id))}
              >
                Remove variant
              </button>
            </div>
          </fieldset>
        );
      })}
      <button
        className="btn"
        type="button"
        disabled={variants.length >= maxAlertVariants}
        onClick={() => list((now) => [...now, newVariant()])}
      >
        Add variant
      </button>
    </div>
  );
}
