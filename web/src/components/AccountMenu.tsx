// The top bar's account area: Log in and Sign up when signed out, an avatar menu when signed in.

import { useEffect, useRef, useState } from "react";
import { api, type User } from "../account-api.ts";
import { tabsFor } from "../account-tabs.ts";
import { openFromClick } from "../auth-dialog.ts";
import { initialOf } from "../avatar.ts";
import { broadcastOf, channelPage } from "../channel.ts";
import { type ChannelInfo, infoPath } from "../channel-info.ts";
import { channelOf } from "../emotes.ts";
import { watchViewer } from "../viewer.ts";
import { Avatar } from "./Avatar.tsx";

export function AccountMenu({ page }: { page?: string }) {
  const [viewer, setViewer] = useState<User | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: close the menu on navigation without losing the signed-in viewer.
  useEffect(() => setOpen(false), [page]);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => watchViewer(setViewer), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  if (viewer === undefined) return <div className="shell-account" aria-hidden="true" />;
  if (viewer === null) {
    return (
      <div className="shell-account">
        {/* Links to the account page, so a middle click or Ctrl-click still opens it; a plain
            click opens the sign-in dialog over this page (#390). */}
        <a
          className="btn"
          href="/account"
          onClick={(event) => openFromClick(event, { kind: "log-in" })}
        >
          Log in
        </a>
        <a
          className="btn fill"
          href="/account"
          onClick={(event) => openFromClick(event, { kind: "sign-up" })}
        >
          Sign up
        </a>
      </div>
    );
  }

  const logOut = async () => {
    await api("POST", "/api/auth/sign-out").catch(() => undefined);
    window.location.reload();
  };

  return (
    <div className="shell-account" ref={root}>
      <button
        ref={button}
        type="button"
        className="avatar"
        aria-label="Account menu"
        title={viewer.name}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {initialOf(viewer.name)}
      </button>
      {open && (
        <div className="account-menu" role="menu" aria-label="Account">
          <MenuHeader key={viewer.name} name={viewer.name} />
          <a role="menuitem" href={channelPage(broadcastOf(viewer.name))}>
            Your channel
          </a>
          {tabsFor(viewer.role).includes("channel") ? (
            <>
              {" "}
              <a role="menuitem" href="/desk">
                Producer desk
              </a>
              <a role="menuitem" href="/account#channel">
                Start streaming
              </a>
            </>
          ) : (
            <StreamingHelp />
          )}
          <a role="menuitem" href="/account#profile">
            Settings
          </a>
          <button role="menuitem" type="button" onClick={() => void logOut()}>
            Log out
          </button>
        </div>
      )}
    </div>
  );
}

function MenuHeader({ name }: { name: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    void api<ChannelInfo>("GET", infoPath(channelOf(name)))
      .then((info) => setUrl(info.avatar_url))
      .catch(() => undefined);
  }, [name]);
  return (
    <div className="account-menu-header">
      <Avatar name={name} url={url} />
      <strong>{name}</strong>
    </div>
  );
}

function StreamingHelp() {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <button
        type="button"
        role="menuitem"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        Start streaming
      </button>
      {expanded && (
        <div className="streaming-help" role="status">
          Ask an admin for streaming access at <a href="mailto:info@subcult.tv">info@subcult.tv</a>.
          Include your display name and what you plan to stream. Once approved, you can make a
          stream key in Channel settings.
        </div>
      )}
    </>
  );
}
