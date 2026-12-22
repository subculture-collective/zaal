// An alert's image or sound on the desk: uploaded at once, used once the settings are saved.

import { useRef, useState } from "react";
import { messageOf, upload } from "../account-api.ts";
import { type AlertSetting, alertFileProblem } from "../alert-settings.ts";

const kinds = {
  image: { label: "Image", accept: "image/png,image/gif,image/webp" },
  sound: { label: "Sound", accept: "audio/mpeg,audio/ogg,.mp3,.ogg" },
};

export function AlertFile({
  slot,
  name,
  setting,
  onChange,
}: {
  slot: "image" | "sound";
  /** Which alert this belongs to, for the controls' names. */
  name: string;
  setting: AlertSetting;
  onChange: (part: Partial<AlertSetting>) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const { label, accept } = kinds[slot];
  const url = setting[`${slot}_url`];

  async function choose(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const problem = alertFileProblem(slot, file);
    if (problem) return setStatus(problem);
    setBusy(true);
    setStatus("Uploading…");
    try {
      const sent = await upload<{ file: string; url: string }>(`/api/channel/alerts/${slot}`, file);
      onChange({ [slot]: sent.file, [`${slot}_url`]: sent.url });
      setStatus("Uploaded. Save to use it.");
    } catch (error) {
      setStatus(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="alert-file">
      {url && slot === "image" && <img src={url} alt={`${name} alert`} />}
      {url && slot === "sound" && (
        // biome-ignore lint/a11y/useMediaCaption: a sound effect the streamer uploaded
        <audio controls preload="none" src={url} aria-label={`${name} sound`} />
      )}
      <input
        ref={picker}
        type="file"
        hidden
        aria-label={`${name} ${slot} file`}
        accept={accept}
        onChange={(event) => void choose(event.currentTarget)}
      />
      <div className="actions">
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          {url ? `Replace ${slot}` : `Upload ${slot}`}
        </button>
        {url && (
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() => {
              setStatus("");
              onChange({ [slot]: "", [`${slot}_url`]: "" });
            }}
          >
            Remove {label.toLowerCase()}
          </button>
        )}
      </div>
      {slot === "sound" && url && (
        <label>
          Volume {setting.volume}%
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={setting.volume}
            onChange={(event) => onChange({ volume: Number(event.target.value) })}
          />
        </label>
      )}
      <p role="status">{status}</p>
    </div>
  );
}
