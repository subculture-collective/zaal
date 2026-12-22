// What one alert shows and plays, the same for a type's standard alert and each variant.

import type { AlertLook } from "../alert-settings.ts";
import { AlertFile } from "./AlertFile.tsx";

export function AlertFields({
  name,
  look,
  standard,
  hint,
  onChange,
}: {
  /** Which alert this is, for the file controls' names. */
  name: string;
  look: AlertLook;
  /** The wording an empty message gives. */
  standard: string;
  /** What the message's placeholders say, if the type has any. */
  hint: string;
  onChange: (part: Partial<AlertLook>) => void;
}) {
  return (
    <>
      <label>
        Seconds on screen
        <input
          type="number"
          required
          min={1}
          max={99}
          value={look.seconds || ""}
          onChange={(e) => onChange({ seconds: Number(e.target.value) })}
        />
      </label>
      <label>
        Message
        <input
          maxLength={160}
          placeholder={standard}
          value={look.message}
          onChange={(e) => onChange({ message: e.target.value })}
        />
      </label>
      {hint && <p className="quiet">{hint}</p>}
      <AlertFile slot="image" name={name} look={look} onChange={onChange} />
      <AlertFile slot="sound" name={name} look={look} onChange={onChange} />
    </>
  );
}
