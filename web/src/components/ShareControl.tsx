// Copy a link, and hand it to the browser's own share sheet where there is one. The link is read
// when the viewer asks, so a player can share the moment it is at.

import { useEffect, useRef, useState } from "react";
import "../styles/share.css";
import { formatDuration } from "../past.ts";
import { shareLink } from "../share.ts";
import { useMenu } from "./useMenu.ts";

interface Props {
  /** The link to share, read at the click. */
  url: () => string;
  /** The timestamped link, when playback has a shareable position. */
  timestampedUrl?: () => string;
  /** Names the copy button. */
  label: string;
  /** Title for the native share sheet. */
  title?: string;
}

export function ShareControl({ url, timestampedUrl, label, title }: Props) {
  const menu = useMenu();
  const [includeTimestamp, setIncludeTimestamp] = useState(false);
  const [moment, setMoment] = useState<string>();
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = (text: string) => {
    setMessage(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(""), 2000);
  };
  const link = () => shareLink(url(), moment, includeTimestamp);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link());
      say("Link copied");
    } catch {
      say("Could not copy the link");
    }
  };
  const send = async () => {
    try {
      await navigator.share({ url: link(), ...(title && { title }) });
    } catch {
      // The viewer closed the sheet, or the browser refused it; the copy button remains.
    }
  };
  return (
    <div className="share-control" ref={menu.root}>
      <button
        ref={menu.button}
        type="button"
        className="btn"
        aria-haspopup="dialog"
        aria-expanded={menu.open}
        onClick={() => {
          setMoment(timestampedUrl?.());
          setIncludeTimestamp(false);
          setMessage("");
          menu.setOpen(!menu.open);
        }}
      >
        {label}
      </button>
      {menu.open && (
        <div className="share-menu" role="dialog" aria-label="Share">
          {moment && (
            <label>
              <input
                type="checkbox"
                checked={includeTimestamp}
                onChange={(event) => setIncludeTimestamp(event.currentTarget.checked)}
              />
              Start at {formatDuration(Number(new URL(moment).searchParams.get("t")) * 1000)}
            </label>
          )}
          <input
            aria-label="Link to share"
            readOnly
            value={link()}
            onFocus={(event) => event.currentTarget.select()}
          />
          <div className="share-menu-actions">
            <button type="button" className="btn fill" onClick={() => void copy()}>
              {message || "Copy link"}
            </button>
            {typeof navigator.share === "function" && (
              <button type="button" className="btn" onClick={() => void send()}>
                Share via…
              </button>
            )}
          </div>
        </div>
      )}
      <output className="sr">{message}</output>
    </div>
  );
}
