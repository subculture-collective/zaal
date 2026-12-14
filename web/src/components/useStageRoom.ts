// The Stage page's LiveKit room: it joins with a token from the control plane, publishes the camera
// and microphone the setup checked, keeps the tiles of the people on stage and what each has muted,
// and leaves the room when the page goes away. In the room it also mutes, turns the camera off and
// switches devices. It says when the host muted your microphone or removed you.

import {
  DisconnectReason,
  type LocalAudioTrack,
  type LocalVideoTrack,
  type RemoteTrack,
  Room,
  RoomEvent,
  Track,
  type TrackPublication,
} from "livekit-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { type DeviceKind, lkKind, rememberDevice } from "../stage-devices.ts";
import {
  hostMutedNote,
  type Join,
  leftNote,
  type StageTile,
  withMuted,
  withoutTrack,
  withTrack,
} from "../stage-room.ts";

/** What the setup checked and hands to the room: tracks already muted or not, as chosen. */
export interface StageMedia {
  camera?: LocalVideoTrack;
  microphone?: LocalAudioTrack;
  /** The ids of the devices in use. */
  cameraId: string;
  microphoneId: string;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** "video" for a camera and "audio" for a microphone; anything else (a screen) is not shown. */
function mutedKind(pub: TrackPublication): "video" | "audio" | undefined {
  if (pub.source === Track.Source.Camera) return "video";
  if (pub.source === Track.Source.Microphone) return "audio";
  return undefined;
}

export function useStageRoom(setStatus: (status: string) => void) {
  const roomRef = useRef<Room | null>(null);
  /** True once the page has gone away, so a join still in flight disconnects. */
  const closed = useRef(false);
  const [tiles, setTiles] = useState<StageTile[]>([]);
  const [inRoom, setInRoom] = useState(false);
  /** The devices in use, for the selects in the room. */
  const [active, setActive] = useState<Record<DeviceKind, string>>({ camera: "", microphone: "" });

  /** Which of the two you publish. */
  const [has, setHas] = useState<Record<DeviceKind, boolean>>({ camera: false, microphone: false });
  /** The room's name, which the host's calls to mute and remove name. */
  const [roomName, setRoomName] = useState("");
  /** The host removed you; the page then offers no way back in on the same page. */
  const [removed, setRemoved] = useState(false);
  /** True while this page mutes its own microphone, so that is not taken for the host's doing. */
  const mutingMyself = useRef(false);

  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      roomRef.current?.disconnect();
    };
  }, []);

  /**
   * Joins the room and publishes what `takeMedia` returns. It is called once, after the room
   * accepted the token, so the setup keeps its camera and microphone until the join is certain.
   */
  const join = useCallback(
    async (get: () => Promise<Join>, takeMedia: () => StageMedia): Promise<void> => {
      setStatus("joining");
      const { url, token, room: name } = await get();
      if (closed.current) return;
      setRemoved(false);
      setRoomName(name);
      const room = new Room({ adaptiveStream: true, dynacast: true });
      roomRef.current = room;
      // Handlers go on before connecting, or tracks already in the room are missed.
      room
        .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, pub, participant) =>
          setTiles((shown) => {
            const kind = mutedKind(pub);
            const next = withTrack(shown, track, participant, false);
            return kind ? withMuted(next, participant.identity, kind, pub.isMuted) : next;
          }),
        )
        .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) =>
          setTiles((shown) => withoutTrack(shown, track)),
        )
        .on(RoomEvent.LocalTrackPublished, (pub: TrackPublication, participant) => {
          const track = pub.track;
          if (!track) return;
          setTiles((shown) => {
            const kind = mutedKind(pub);
            const next = withTrack(shown, track, participant, true);
            return kind ? withMuted(next, participant.identity, kind, pub.isMuted) : next;
          });
        })
        // Muting keeps the track published, so the tile stays and says what is off.
        .on(RoomEvent.TrackMuted, (pub: TrackPublication, participant) => {
          const kind = mutedKind(pub);
          if (kind) setTiles((shown) => withMuted(shown, participant.identity, kind, true));
          // Your own microphone went quiet and you did not do it: the host muted it.
          if (participant === room.localParticipant && kind === "audio" && !mutingMyself.current) {
            setStatus(hostMutedNote);
          }
        })
        .on(RoomEvent.TrackUnmuted, (pub: TrackPublication, participant) => {
          const kind = mutedKind(pub);
          if (kind) setTiles((shown) => withMuted(shown, participant.identity, kind, false));
        })
        .on(RoomEvent.ParticipantDisconnected, (participant) =>
          setTiles((shown) => shown.filter((tile) => tile.identity !== participant.identity)),
        )
        .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
          if (roomRef.current === room) roomRef.current = null;
          const byHost = reason === DisconnectReason.PARTICIPANT_REMOVED;
          setTiles([]);
          setInRoom(false);
          setRemoved(byHost);
          setStatus(leftNote(byHost));
        });
      await room.connect(url, token);
      if (closed.current) {
        room.disconnect();
        return;
      }
      // The setup's own tracks go out as they are, muted or not, so no device is opened twice.
      const media = takeMedia();
      setActive({ camera: media.cameraId, microphone: media.microphoneId });
      setHas({ camera: media.camera !== undefined, microphone: media.microphone !== undefined });
      setInRoom(true);
      try {
        if (media.microphone) await room.localParticipant.publishTrack(media.microphone);
        if (media.camera) await room.localParticipant.publishTrack(media.camera);
      } catch (error) {
        media.microphone?.stop();
        media.camera?.stop();
        room.disconnect();
        throw error;
      }
      setStatus(`on stage in ${name}`);
    },
    [setStatus],
  );

  const leave = useCallback(() => roomRef.current?.disconnect(), []);

  /** Mutes or unmutes the microphone, or turns the camera off or on. The track stays published. */
  const toggle = useCallback(
    async (kind: DeviceKind): Promise<void> => {
      const me = roomRef.current?.localParticipant;
      if (!me) return;
      mutingMyself.current = true;
      try {
        if (kind === "camera") await me.setCameraEnabled(!me.isCameraEnabled);
        else await me.setMicrophoneEnabled(!me.isMicrophoneEnabled);
      } catch (error) {
        setStatus(message(error));
      } finally {
        mutingMyself.current = false;
      }
    },
    [setStatus],
  );

  /** Switches the camera or microphone in use without leaving, and remembers the choice. */
  const switchDevice = useCallback(
    async (kind: DeviceKind, id: string): Promise<void> => {
      const room = roomRef.current;
      if (!room || id === active[kind]) return;
      // The select shows the new device at once, and goes back if the browser cannot switch.
      const before = active[kind];
      setActive((now) => ({ ...now, [kind]: id }));
      try {
        if (await room.switchActiveDevice(lkKind(kind), id, true)) {
          rememberDevice(kind, id);
        } else {
          setActive((now) => ({ ...now, [kind]: before }));
          setStatus(`could not switch the ${kind}`);
        }
      } catch (error) {
        setActive((now) => ({ ...now, [kind]: before }));
        setStatus(message(error));
      }
    },
    [active, setStatus],
  );

  return { tiles, inRoom, removed, roomName, has, active, join, leave, toggle, switchDevice };
}
