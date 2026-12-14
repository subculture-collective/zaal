// The player's Keyboard shortcuts dialog: a native modal dialog that lists the rows of the table
// the key handler reads (player-keys.ts). PlayerFrame renders it inside the player frame, so it
// shows in full screen, which draws only the frame; it opens and closes with showModal() and
// close() on the ref it is given.
import { memo, type Ref } from "react";
import type { PlayerKey } from "../../player-keys.ts";

interface Props {
  ref: Ref<HTMLDialogElement>;
  shortcuts: readonly PlayerKey[];
  /** Called after the dialog closes, however it closed. */
  onClose: () => void;
}

export const ShortcutsDialog = memo(function ShortcutsDialog({ ref, shortcuts, onClose }: Props) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop is a mouse shortcut; Escape and the Close button are the keyboard's
    <dialog
      ref={ref}
      className="player-keys"
      aria-labelledby="player-keys-title"
      onClose={onClose}
      onClick={(event) => {
        // The backdrop is the dialog element itself; the panel is inside.
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="player-keys-panel">
        <header>
          <h2 id="player-keys-title">Keyboard shortcuts</h2>
          <form method="dialog">
            <button type="submit" className="player-keys-close" aria-label="Close">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </form>
        </header>
        <table>
          <thead>
            <tr>
              <th scope="col">What it does</th>
              <th scope="col">Keys</th>
            </tr>
          </thead>
          <tbody>
            {shortcuts.map((row) => (
              <tr key={row.action}>
                <td>
                  {row.label}
                  {row.note && <small>{row.note}</small>}
                </td>
                <td>
                  {row.keys.map((key, index) => (
                    <span key={key}>
                      {index > 0 && " or "}
                      <kbd>{key}</kbd>
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </dialog>
  );
});
