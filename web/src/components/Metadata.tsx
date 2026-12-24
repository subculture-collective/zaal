// The producer desk's stream details: what a viewer reads about the stream under way. The rest of
// a channel's info stays in channel settings (ChannelInfo.tsx).

import { useEffect, useId, useState } from "react";
import { api } from "../account-api.ts";
import {
  announceInfo,
  type ChannelInfo,
  infoPath,
  onInfoSaved,
  parseTags,
} from "../channel-info.ts";
import { LanguageField, MatureField, TagsField } from "./ChannelInfo.tsx";
import { FormError, useAttempt } from "./useAttempt.tsx";

const MAX_TITLE = 140;

/** The stream details as stored and as typed, and saving them. */
export function useStreamDetails(channel: string) {
  const path = infoPath(channel);
  const [info, setInfo] = useState<ChannelInfo>();
  // The tags as typed, so commas and spaces stay while the streamer types.
  const [tags, setTags] = useState("");
  const [status, setStatus] = useState("Loading stream details…");
  const [saving, setSaving] = useState(false);
  const [error, attempt] = useAttempt();
  useEffect(() => {
    // A reply that arrives after this effect is replaced must not overwrite what is typed.
    let current = true;
    void attempt(async () => {
      try {
        const data = await api<ChannelInfo>("GET", path);
        if (!current) return;
        setInfo(data);
        setTags(data.tags.join(", "));
      } finally {
        if (current) setStatus("");
      }
    });
    return () => {
      current = false;
    };
  }, [attempt, path]);
  // The full form in channel settings saved: show what it stored.
  useEffect(
    () =>
      onInfoSaved(channel, (stored) => {
        setInfo(stored);
        setTags(stored.tags.join(", "));
      }),
    [channel],
  );

  const change = (patch: Partial<ChannelInfo>) => {
    setStatus("");
    if (info) setInfo({ ...info, ...patch });
  };
  const changeTags = (typed: string) => {
    setStatus("");
    setTags(typed);
  };
  /** Saves what is typed. True once it is stored. */
  async function save(): Promise<boolean> {
    if (!info || saving) return false;
    let done = false;
    setSaving(true);
    setStatus("Saving…");
    await attempt(async () => {
      try {
        // PUT replaces the whole profile. Keep unrelated changes from channel settings.
        const latest = await api<ChannelInfo>("GET", path);
        const stored = await api<ChannelInfo>("PUT", path, {
          ...latest,
          title: info.title,
          category: info.category,
          tags: parseTags(tags),
          language: info.language,
          mature: info.mature,
        });
        setInfo(stored);
        setTags(stored.tags.join(", "));
        announceInfo(channel, stored);
        setStatus("Stream details saved.");
        done = true;
      } catch (failure) {
        setStatus("");
        throw failure;
      }
    });
    setSaving(false);
    return done;
  }
  return { info, tags, status, saving, error, change, changeTags, save };
}

interface FieldProps {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}

export function TitleField({ value, disabled, onChange }: FieldProps) {
  const count = useId();
  return (
    <label>
      Stream title
      <input
        disabled={disabled}
        maxLength={MAX_TITLE}
        value={value}
        aria-describedby={count}
        onChange={(e) => onChange(e.target.value)}
      />
      <span id={count} className="hint">
        {value.length} of {MAX_TITLE} characters
      </span>
    </label>
  );
}

export function CategoryField({ value, disabled, onChange }: FieldProps) {
  return (
    <label>
      Category
      <input
        disabled={disabled}
        maxLength={50}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

export function Metadata({ channel }: { channel: string }) {
  const { info, tags, status, saving, error, change, changeTags, save } = useStreamDetails(channel);
  return (
    <section>
      <h2>Stream details</h2>
      {info && (
        <form
          aria-label="Stream details"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <TitleField
            value={info.title}
            disabled={saving}
            onChange={(title) => change({ title })}
          />
          <CategoryField
            value={info.category}
            disabled={saving}
            onChange={(category) => change({ category })}
          />
          <TagsField value={tags} disabled={saving} onChange={changeTags} />
          <LanguageField
            value={info.language}
            disabled={saving}
            onChange={(language) => change({ language })}
          />
          <MatureField
            checked={info.mature}
            disabled={saving}
            onChange={(mature) => change({ mature })}
          />
          <button className="btn fill" disabled={saving} type="submit">
            Save changes
          </button>
        </form>
      )}
      <p role="status">{status}</p>
      <FormError message={error} />
    </section>
  );
}
