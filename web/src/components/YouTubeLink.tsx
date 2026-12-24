// The YouTube channel that the streamer's recordings can go to (#897), and which of them do.

import { useState } from "react";
import { type Privacy, privacyChoices, type YouTube } from "../youtube.ts";

export function YouTubeLink({
  youTube,
  busy,
  onLink,
  onUnlink,
  onSave,
}: {
  youTube: YouTube;
  busy: boolean;
  onLink: () => void;
  onUnlink: () => void;
  onSave: (choice: { auto: boolean; privacy: Privacy }) => void;
}) {
  const [auto, setAuto] = useState(youTube.auto);
  const [privacy, setPrivacy] = useState(youTube.privacy);
  const { channel, problem } = youTube;
  const link = (
    <button type="button" className="btn" disabled={busy} onClick={onLink}>
      {channel ? "Link again" : "Link a YouTube channel"}
    </button>
  );
  return (
    <section aria-labelledby="youtube-title" className="recordings-youtube">
      <h3 id="youtube-title">Recordings on YouTube</h3>
      {!channel && (
        <>
          <p>
            Zaal can send your recordings to your own YouTube channel, where they stay after they
            are deleted here.
          </p>
          {link}
        </>
      )}
      {channel && (
        <>
          <p>
            Linked to{" "}
            <a href={`https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`}>
              {channel.title}
            </a>
            .
          </p>
          {problem && (
            <>
              <p role="alert" className="error">
                {problem}
              </p>
              {link}
            </>
          )}
          <form
            aria-label="Recordings on YouTube"
            onSubmit={(event) => {
              event.preventDefault();
              onSave({ auto, privacy });
            }}
          >
            <label>
              <input
                type="checkbox"
                checked={auto}
                onChange={(event) => setAuto(event.currentTarget.checked)}
              />{" "}
              Send each recording after the broadcast ends
            </label>
            <label>
              Who can watch them on YouTube
              <select
                value={privacy}
                onChange={(event) => setPrivacy(event.currentTarget.value as Privacy)}
              >
                {privacyChoices.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <div className="clip-actions">
              <button type="submit" className="btn" disabled={busy}>
                Save
              </button>
              <button type="button" className="btn" disabled={busy} onClick={onUnlink}>
                Unlink
              </button>
            </div>
          </form>
        </>
      )}
      {/* YouTube asks this of everyone who uses its API. */}
      <p className="quiet">
        Uploads are under the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>{" "}
        and <a href="https://policies.google.com/privacy">Google's privacy policy</a>. You can also
        end the link in <a href="https://myaccount.google.com/permissions">your Google account</a>.
      </p>
    </section>
  );
}
