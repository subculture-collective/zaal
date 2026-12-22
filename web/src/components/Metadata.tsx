// The producer desk's stream details: what a viewer reads about the stream under way. The rest of
// a channel's info stays in channel settings (ChannelInfo.tsx).

import { type FormEvent, useEffect, useId, useState } from "react";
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

export function Metadata({ channel }: { channel: string }) {
  const path = infoPath(channel);
  const [info, setInfo] = useState<ChannelInfo>();
  // The tags as typed, so commas and spaces stay while the streamer types.
  const [tags, setTags] = useState("");
  const [status, setStatus] = useState("Loading stream details…");
  const [saving, setSaving] = useState(false);
  const [error, attempt] = useAttempt();
  const count = useId();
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
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!info || saving) return;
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
      } catch (failure) {
        setStatus("");
        throw failure;
      }
    });
    setSaving(false);
  }
  return (
    <section>
      <h2>Stream details</h2>
      {info && (
        <form aria-label="Stream details" onSubmit={save}>
          <label>
            Stream title
            <input
              disabled={saving}
              maxLength={MAX_TITLE}
              value={info.title}
              aria-describedby={count}
              onChange={(e) => change({ title: e.target.value })}
            />
            <span id={count} className="hint">
              {info.title.length} of {MAX_TITLE} characters
            </span>
          </label>
          <label>
            Category
            <input
              disabled={saving}
              maxLength={50}
              value={info.category}
              onChange={(e) => change({ category: e.target.value })}
            />
          </label>
          <TagsField
            value={tags}
            disabled={saving}
            onChange={(typed) => {
              setStatus("");
              setTags(typed);
            }}
          />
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
