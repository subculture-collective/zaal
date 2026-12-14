// A channel's avatar in the channel settings: the current image, a button to upload a new one and
// one to remove it. Each acts at once, apart from the form's Save. The server checks every rule;
// the form only says what they are.

import { useId, useRef, useState } from "react";
import { api, upload } from "../account-api.ts";
import { AVATAR_ACCEPT, AVATAR_MAX_SIDE, avatarFileProblem, avatarPath } from "../avatar.ts";
import { initialOf } from "../viewer.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

export function AvatarUpload({
  channel,
  url,
  onChange,
}: {
  channel: string;
  /** The avatar's address, or empty for none. */
  url: string;
  onChange: (url: string) => void;
}) {
  const hintId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [error, attempt] = useAttempt();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  // An image that fails to load shows the letter instead, until the address changes.
  const [broken, setBroken] = useState<string>();

  const act = (message: string, action: () => Promise<string>) =>
    attempt(async () => {
      setDone("");
      setBusy(true);
      try {
        onChange(await action());
        setDone(message);
      } finally {
        setBusy(false);
      }
    });

  const choose = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    void act("Avatar saved", async () => {
      const problem = avatarFileProblem(file);
      if (problem) throw new Error(problem);
      return (await upload<{ avatar_url: string }>(avatarPath(channel), file)).avatar_url;
    });
  };

  return (
    <fieldset className="avatar-field" aria-describedby={hintId}>
      <legend>Avatar</legend>
      <div className="avatar-row">
        {url && broken !== url ? (
          <img
            className="badge avatar-preview"
            src={url}
            alt="Your avatar"
            referrerPolicy="no-referrer"
            onError={() => setBroken(url)}
          />
        ) : (
          <span className="badge avatar-preview" role="img" aria-label="No avatar yet">
            {initialOf(channel)}
          </span>
        )}
        <div className="avatar-actions">
          <input
            ref={picker}
            type="file"
            hidden
            aria-label="Avatar image file"
            accept={AVATAR_ACCEPT}
            onChange={(event) => choose(event.currentTarget)}
          />
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() => picker.current?.click()}
          >
            {url ? "Upload a new image" : "Upload an image"}
          </button>
          {url && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() =>
                act("Avatar removed", async () => {
                  await api("DELETE", avatarPath(channel));
                  return "";
                })
              }
            >
              Remove avatar
            </button>
          )}
          <span className="quiet" aria-live="polite">
            {done}
          </span>
        </div>
      </div>
      <span id={hintId} className="hint">
        JPEG, PNG or WebP, up to 2 MB. It is cropped to a square from the middle and shrunk to at
        most {AVATAR_MAX_SIDE} by {AVATAR_MAX_SIDE} pixels. It changes as soon as you choose it, not
        on Save.
      </span>
      <FormError message={error} />
    </fieldset>
  );
}
