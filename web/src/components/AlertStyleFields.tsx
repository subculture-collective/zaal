// How one alert looks: font, sizes, colours and animations. Untouched, it is the source's own.

import { sourceColours } from "../alert-card.ts";
import {
  type AlertAnimation,
  type AlertFont,
  type AlertStyle,
  defaultStyle,
} from "../alert-settings.ts";

const colours = [
  ["color", "Text colour"],
  ["accent", "Accent colour"],
  ["background", "Background colour"],
] as const;

const animations = [
  ["", "None"],
  ["fade", "Fade"],
  ["slide-up", "Slide up"],
  ["slide-down", "Slide down"],
  ["pop", "Pop"],
] as const;

export function AlertStyleFields({
  style,
  onChange,
}: {
  style: AlertStyle;
  onChange: (style: AlertStyle) => void;
}) {
  const set = (part: Partial<AlertStyle>) => onChange({ ...style, ...part });
  return (
    <fieldset>
      <legend>Style</legend>
      <label>
        Font
        <select value={style.font} onChange={(e) => set({ font: e.target.value as AlertFont })}>
          <option value="">System</option>
          <option value="gabarito">Gabarito</option>
          <option value="mono">Sometype Mono</option>
          <option value="serif">Serif</option>
        </select>
      </label>
      <label>
        Text size, pixels
        <input
          type="number"
          min={8}
          max={96}
          placeholder="Fits the source"
          value={style.size || ""}
          onChange={(e) => set({ size: Number(e.target.value) })}
        />
      </label>
      {colours.map(([key, label]) => (
        <label key={key}>
          {label}
          <input
            type="color"
            value={style[key] || sourceColours[key]}
            onChange={(e) => set({ [key]: e.target.value })}
          />
        </label>
      ))}
      <label>
        Background opacity {style.opacity}%
        <input
          type="range"
          min={0}
          max={100}
          value={style.opacity}
          onChange={(e) => set({ opacity: Number(e.target.value) })}
        />
      </label>
      <label>
        Padding, pixels
        <input
          type="number"
          min={0}
          max={64}
          placeholder="Grows with the text"
          value={style.padding ?? ""}
          onChange={(e) => set({ padding: e.target.value === "" ? null : Number(e.target.value) })}
        />
      </label>
      <label>
        Rounded corners, pixels
        <input
          type="number"
          required
          min={0}
          max={48}
          value={style.radius}
          onChange={(e) => set({ radius: Number(e.target.value) })}
        />
      </label>
      {(["in", "out"] as const).map((way) => (
        <label key={way}>
          Animation {way}
          <select
            value={style[way]}
            onChange={(e) => set({ [way]: e.target.value as AlertAnimation })}
          >
            {animations.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ))}
      <button className="btn" type="button" onClick={() => onChange({ ...defaultStyle })}>
        Reset style
      </button>
    </fieldset>
  );
}
