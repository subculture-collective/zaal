// The channel page's accent colour, saved with the rest of the channel form. accent.ts shades the
// chosen colour for each theme, so there is nothing to refuse here.
export function AccentField({
  value,
  onChange,
}: {
  /** #rrggbb, or empty for Zaal's own colour. */
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <fieldset className="accent-field" aria-describedby="accent-hint">
      <legend>Accent colour</legend>
      <div className="actions">
        <input
          type="color"
          name="accent"
          aria-label="Accent colour"
          // Zaal's mint stands in while none is chosen; it is not saved until picked.
          value={value || "#1fae86"}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
        {value ? (
          <button className="btn" type="button" onClick={() => onChange("")}>
            Use Zaal’s colour
          </button>
        ) : (
          <span className="quiet">Zaal’s colour</span>
        )}
      </div>
      <span id="accent-hint" className="hint">
        Highlights your channel page. Each theme darkens or lightens it as far as it must to stay
        readable. It changes when you press Save.
      </span>
    </fieldset>
  );
}
