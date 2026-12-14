// The invite controls of a streamer's Stage page, and the note a guest reads above Join. The
// link is a secret: it sits in a field marked for analytics (secret.ts), and Copy writes it with
// the clipboard API, which fires no copy event for the page's scripts to see.

import { useEffect, useId, useRef, useState } from "react";
import {
  defaultInviteLifetime,
  formatExpiry,
  guestNote,
  hostNote,
  inviteLifetimes,
} from "../stage-invite.ts";
import { api } from "../stage-room.ts";
import { secret } from "./secret.ts";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How long the Copy button says Copied. */
const copiedFor = 2000;

/** What a guest reads above Join. */
export function GuestNote() {
  return <p className="note quiet">{guestNote}</p>;
}

/** Makes, copies and revokes invite links, and says what joining means before the first. */
export function InviteControls({ setStatus }: { setStatus: (status: string) => void }) {
  const lifetimeId = useId();
  const [seconds, setSeconds] = useState(defaultInviteLifetime);
  const [link, setLink] = useState<{ url: string; expires: Date } | null>(null);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const make = () =>
    api<{ invite_url: string; expires_at: string }>("POST", "/api/stage/invites", {
      expires_in: seconds,
    })
      .then((made) => {
        setLink({ url: made.invite_url, expires: new Date(made.expires_at) });
        setCopied(false);
        setStatus("invite link made");
      })
      .catch((error) => setStatus(message(error)));
  const revoke = () =>
    api("DELETE", "/api/stage/invites")
      .then(() => {
        setLink(null);
        setStatus("invite links revoked");
      })
      .catch((error) => setStatus(message(error)));
  const copy = async () => {
    if (link === null) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), copiedFor);
    } catch {
      // The browser refused the clipboard: select the link so the streamer can copy it by hand.
      field.current?.select();
      setStatus("could not copy the link; it is selected, press Ctrl+C to copy it");
    }
  };

  return (
    <section className="row" aria-label="Guest invites">
      <p className="note quiet">{hostNote}</p>
      <label htmlFor={lifetimeId}>Invite lasts</label>
      <select id={lifetimeId} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
        {inviteLifetimes.map((choice) => (
          <option key={choice.seconds} value={choice.seconds}>
            {choice.label}
          </option>
        ))}
      </select>
      <button type="button" className="btn" onClick={make}>
        Make an invite link
      </button>
      <button type="button" className="btn" onClick={revoke}>
        Revoke invite links
      </button>
      {link !== null && (
        <>
          <input
            {...secret("invite-link")}
            ref={field}
            aria-label="Invite link"
            readOnly
            value={link.url}
          />
          <button type="button" className="btn" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy"}
          </button>
          <p className="quiet invite-expiry">
            Works until{" "}
            <time dateTime={link.expires.toISOString()}>
              {formatExpiry(link.expires, new Date())}
            </time>
            .
          </p>
        </>
      )}
    </section>
  );
}
