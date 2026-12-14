// The Stage page: a LiveKit room where a streamer talks with the guests they invite.
//
// With #invite=… in the URL it is a guest's page: pick a name, check the camera and microphone
// (DeviceSetup.tsx) and join. Without one, a signed-in streamer checks them and joins their own
// room, and makes invite links. In the room each person mutes, turns the camera off and switches
// devices (DeviceControls.tsx). The streamer can mute a guest's microphone or remove a guest from
// the tile, and a removed guest is told so. Join tokens come from the control plane
// (control/README.md#stage); LiveKit admits no one without one.

import { useEffect, useId, useRef, useState } from "react";
import {
  api,
  canModerate,
  caption,
  hasPicture,
  type Join,
  muteGuest,
  removeConsequence,
  removeGuest,
  removeQuestion,
  type StageTile,
  stateNote,
} from "../stage-room.ts";
import "../styles/stage.css";
import { DeviceControls } from "./DeviceControls.tsx";
import { DeviceSetup } from "./DeviceSetup.tsx";
import { Shell } from "./Shell.tsx";
import { GuestNote, InviteControls } from "./StageInvite.tsx";
import { type StageMedia, useStageRoom } from "./useStageRoom.ts";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The invite of a guest's page. It leaves the address, which analytics records
 * (deploy/tv/README.md#analytics), and stays in this page's history entry for a reload.
 */
function guestInvite(): string | null {
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
  if (invite) {
    history.replaceState({ invite }, "", location.pathname + location.search);
    return invite;
  }
  const kept: unknown = history.state?.invite;
  return typeof kept === "string" ? kept : null;
}

export function Stage() {
  const [invite] = useState(guestInvite);
  const [status, setStatus] = useState(invite ? "you are invited on stage" : "loading");
  const room = useStageRoom(setStatus);
  const me = room.tiles.find((tile) => tile.local);
  /** The guest the streamer is being asked to remove. */
  const [removing, setRemoving] = useState<StageTile | null>(null);

  const act = (run: () => Promise<unknown>, done: string) =>
    run()
      .then(() => setStatus(done))
      .catch((error) => setStatus(message(error)));

  return (
    <Shell>
      <h1>Stage</h1>
      <p role="status" className="quiet">
        {status}
      </p>
      {invite ? (
        <GuestForm invite={invite} room={room} setStatus={setStatus} />
      ) : (
        <HostControls room={room} setStatus={setStatus} />
      )}
      {invite && room.removed && (
        <p className="note quiet">Ask the host for a new invite link to come back.</p>
      )}
      {room.inRoom && (
        <>
          <DeviceControls
            me={room.tiles.find((tile) => tile.local)}
            has={room.has}
            active={room.active}
            onToggle={(kind) => void room.toggle(kind)}
            onSwitch={(kind, id) => void room.switchDevice(kind, id)}
          />
          <button type="button" className="btn" onClick={room.leave}>
            Leave
          </button>
        </>
      )}
      <section className="tiles" aria-label="On stage">
        {room.tiles.map((tile) => (
          <Tile
            key={tile.identity}
            tile={tile}
            host={
              canModerate(me, tile)
                ? {
                    mute: () =>
                      act(
                        () => muteGuest(room.roomName, tile.identity),
                        `muted ${tile.name}'s microphone`,
                      ),
                    remove: () => setRemoving(tile),
                  }
                : undefined
            }
          />
        ))}
      </section>
      {removing && (
        <ConfirmRemove
          name={removing.name}
          done={(confirmed) => {
            const who = removing;
            setRemoving(null);
            if (confirmed) {
              act(
                () => removeGuest(room.roomName, who.identity),
                `removed ${who.name} from the stage`,
              );
            }
          }}
        />
      )}
    </Shell>
  );
}

interface Controls {
  room: ReturnType<typeof useStageRoom>;
  setStatus: (status: string) => void;
}

/**
 * Joins on a token and the setup's tracks. A failed join shows its message and opens the setup
 * again (`retry`), so the person gets a camera and microphone that are live.
 */
function useJoin({ room, setStatus }: Controls, get: () => Promise<Join>, retry: () => void) {
  return (take: () => StageMedia) => {
    room.join(get, take).catch((error) => {
      setStatus(message(error));
      retry();
    });
  };
}

function GuestForm({ invite, room, setStatus }: Controls & { invite: string }) {
  const [name, setName] = useState("");
  /** Changes after a failed join, which gives the setup a camera and microphone of its own. */
  const [attempt, setAttempt] = useState(0);
  const join = useJoin(
    { room, setStatus },
    () => api<Join>("POST", "/api/stage/join", { invite, name }),
    () => setAttempt((n) => n + 1),
  );

  // A guest the host removed has no setup to go through again: the link they used is revoked.
  if (room.inRoom || room.removed) return null;
  return (
    <DeviceSetup key={attempt} joinLabel="Go on stage" onJoin={join}>
      <GuestNote />
      <label>
        Your name{" "}
        <input
          name="name"
          required
          autoComplete="nickname"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
    </DeviceSetup>
  );
}

function HostControls({ room, setStatus }: Controls) {
  /** Whether the signed-in account may have a stage. */
  const [host, setHost] = useState(false);
  const [opened, setOpened] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function check(): Promise<void> {
      try {
        const me = await api<{ name: string; role: string }>("GET", "/api/me", undefined, {
          signal: controller.signal,
        });
        if (me.role !== "streamer" && me.role !== "admin") {
          setStatus("only streamers have a stage");
          return;
        }
        setHost(true);
        setStatus(`signed in as ${me.name}`);
      } catch {
        if (!controller.signal.aborted) {
          setStatus("sign in as a streamer on the account page");
        }
      }
    }
    void check();
    return () => controller.abort();
  }, [setStatus]);

  const join = useJoin(
    { room, setStatus },
    () => api<Join>("POST", "/api/stage/room"),
    () => setAttempt((n) => n + 1),
  );

  if (!host) return null;
  return (
    <>
      {!room.inRoom &&
        (opened ? (
          <DeviceSetup
            key={attempt}
            joinLabel="Go on stage"
            onJoin={join}
            onCancel={() => setOpened(false)}
          />
        ) : (
          <section className="row">
            <button type="button" className="btn fill" onClick={() => setOpened(true)}>
              Join my stage
            </button>
          </section>
        ))}
      <InviteControls setStatus={setStatus} />
    </>
  );
}

/** What the streamer can do to a guest's tile. */
interface HostActions {
  mute: () => void;
  remove: () => void;
}

/**
 * One person on stage: their video, and their sound when they are not you. The streamer's page
 * also gives each guest's tile Mute and Remove.
 */
function Tile({ tile, host }: { tile: StageTile; host?: HostActions }) {
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const element = video.current;
    const track = tile.video;
    if (!element || !track) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [tile.video]);

  useEffect(() => {
    const element = audio.current;
    const track = tile.audio;
    if (!element || !track) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [tile.audio]);

  const note = stateNote(tile);
  const picture = hasPicture(tile);
  return (
    <figure
      data-identity={tile.identity}
      data-role={tile.role}
      data-camera={picture ? "on" : "off"}
      data-muted={tile.micMuted ? "true" : undefined}
      className={tile.local ? "local" : undefined}
    >
      <div className="frame">
        {/* Your own microphone is never played back; a remote one plays from its own element. */}
        <video ref={video} autoPlay playsInline muted />
        {/* A camera that is off sends no picture, so the last frame would freeze: the name shows. */}
        {!picture && (
          <span className="away" aria-hidden="true">
            {tile.name}
          </span>
        )}
      </div>
      {tile.audio && (
        // biome-ignore lint/a11y/useMediaCaption: live speech from the room has no caption track.
        <audio ref={audio} hidden />
      )}
      <figcaption>
        {caption(tile)}
        {note && <span className="quiet"> · {note}</span>}
      </figcaption>
      {host && (
        <div className="host-actions">
          {/* A guest who is already muted has nothing to mute; the tile says so. */}
          <button
            type="button"
            className="btn"
            aria-label={`Mute ${tile.name}`}
            disabled={tile.micMuted}
            onClick={host.mute}
          >
            Mute
          </button>
          <button
            type="button"
            className="btn"
            aria-label={`Remove ${tile.name}`}
            onClick={host.remove}
          >
            Remove
          </button>
        </div>
      )}
    </figure>
  );
}

/**
 * Asks before a guest is removed. Cancel, Escape and a click outside leave them on stage. The
 * browser gives the focus back to Remove when it closes.
 */
function ConfirmRemove({ name, done }: { name: string; done: (confirmed: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const confirmed = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (element && !element.open) element.showModal();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="stage-confirm"
      aria-labelledby={heading}
      onClose={() => done(confirmed.current)}
    >
      <h3 id={heading}>{removeQuestion(name)}</h3>
      <p>{removeConsequence}</p>
      <div className="actions">
        <button className="btn" type="button" onClick={() => dialog.current?.close()}>
          Cancel
        </button>
        <button
          className="btn fill"
          type="button"
          onClick={() => {
            confirmed.current = true;
            dialog.current?.close();
          }}
        >
          Remove {name}
        </button>
      </div>
    </dialog>
  );
}
