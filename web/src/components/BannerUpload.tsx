// A channel's banner in the channel settings, uploaded and removed at once, like the avatar. The
// server checks every rule; the form only says what they are.

import { useRef, useState } from "react";
import { api, upload } from "../account-api.ts";
import { AVATAR_ACCEPT, avatarFileProblem } from "../avatar.ts";
import { FormError, useAttempt } from "./useAttempt.tsx";

export function BannerUpload({
  channel,
  url,
  onChange,
}: {
  channel: string;
  /** The banner's address, or empty for none. */
  url: string;
  onChange: (url: string) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [error, attempt] = useAttempt();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const path = `/api/channels/${encodeURIComponent(channel)}/banner`;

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
    void act("Banner saved", async () => {
      // The same file types and size as an avatar; the server also wants it wide enough.
      const problem = avatarFileProblem(file);
      if (problem) throw new Error(problem);
      return (await upload<{ banner_url: string }>(path, file)).banner_url;
    });
  };

  return (
    <fieldset className="banner-field" aria-describedby="banner-hint">
      <legend>Banner</legend>
      {url && <img className="banner-preview" src={url} alt="Your banner" />}
      <input
        ref={picker}
        type="file"
        hidden
        aria-label="Banner image file"
        accept={AVATAR_ACCEPT}
        onChange={(event) => choose(event.currentTarget)}
      />
      <div className="actions">
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          {url ? "Upload a new banner" : "Upload a banner"}
        </button>
        {url && (
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() =>
              act("Banner removed", async () => {
                await api("DELETE", path);
                return "";
              })
            }
          >
            Remove banner
          </button>
        )}
        <span className="quiet" aria-live="polite">
          {done}
        </span>
      </div>
      <span id="banner-hint" className="hint">
        JPEG, PNG or WebP, up to 2 MB and at least 1200 pixels wide. The channel page crops it to a
        wide strip from the middle. It changes as soon as you choose it, not on Save.
      </span>
      <FormError message={error} />
    </fieldset>
  );
}
