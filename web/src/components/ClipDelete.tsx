// Delete clip on a clip's page, with a confirmation. The page shows it when controld says the
// viewer may (`can_delete`: they made the clip, or stream the channel it was made on); controld
// checks again. The confirmation is a modal dialog, as the report dialogs are.

import { useEffect, useRef, useState } from "react";
import { type Clip, deleteClip } from "../clips.ts";

export function ClipDelete({ clip, onDeleted }: { clip: Clip; onDeleted: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  // Opens as a modal; Escape and Cancel close it, and the browser gives the focus back.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  async function confirm(): Promise<void> {
    setBusy(true);
    try {
      await deleteClip(clip.id);
      setOpen(false);
      onDeleted();
    } catch (error) {
      setStatus((error as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <p>
        <button
          ref={opener}
          id="clip-delete"
          type="button"
          onClick={() => {
            setStatus("");
            setOpen(true);
          }}
        >
          Delete clip
        </button>
      </p>
      <dialog
        ref={dialog}
        className="clip-delete-dialog"
        aria-labelledby="clip-delete-heading"
        onClose={() => setOpen(false)}
      >
        <h2 id="clip-delete-heading">Delete this clip?</h2>
        <p>
          It leaves every list and its link stops working. The broadcast it came from stays as it
          is. This cannot be undone.
        </p>
        <p className="clip-delete-actions">
          <button type="button" onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </button>{" "}
          <button id="clip-delete-confirm" type="button" onClick={confirm} disabled={busy}>
            Delete clip
          </button>
        </p>
        <output>{status}</output>
      </dialog>
    </>
  );
}
