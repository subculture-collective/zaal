// The camera and microphone of the Stage setup: it asks the browser for each on its own, so a
// missing camera does not stop the microphone, keeps the device lists and the level meter, and
// hands the same tracks to the room (useStageRoom.ts) when the person joins, so the camera is
// opened once.

import {
  type AudioCaptureOptions,
  createLocalAudioTrack,
  createLocalVideoTrack,
  type LocalAudioTrack,
  type LocalVideoTrack,
  type VideoCaptureOptions,
} from "livekit-client";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import {
  type Access,
  accessFromError,
  type DeviceInfo,
  type DeviceKind,
  deviceChoices,
  levelOf,
  rememberDevice,
  rememberedDevice,
  selectedDevice,
} from "../stage-devices.ts";
import type { StageMedia } from "./useStageRoom.ts";

/** The browser's inputs. Labels appear only after permission, and `refresh` reads them again. */
export function useDeviceList() {
  const [list, setList] = useState<DeviceInfo[]>([]);
  const refresh = useCallback(() => {
    navigator.mediaDevices
      ?.enumerateDevices()
      .then(setList)
      .catch(() => setList([]));
  }, []);
  useEffect(() => {
    refresh();
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", refresh);
  }, [refresh]);
  return { list, refresh };
}

type Tracks = { camera?: LocalVideoTrack; microphone?: LocalAudioTrack };

/** How often the meter reads the microphone. */
const meterEvery = 50;

/** What to ask of the devices beside which one. A change opens the device again. */
export interface CaptureOptions {
  camera?: Omit<VideoCaptureOptions, "deviceId">;
  microphone?: Omit<AudioCaptureOptions, "deviceId">;
}

/**
 * Opens a device again when it was opened with something else than is asked of it now. One the
 * browser did not give stays closed.
 */
function useReopen(
  kind: DeviceKind,
  options: object | undefined,
  opened: RefObject<Partial<Record<DeviceKind, string>>>,
  access: Access,
  reopen: (kind: DeviceKind) => Promise<void>,
) {
  const asked = JSON.stringify(options);
  useEffect(() => {
    if (access === "ready" && opened.current[kind] !== asked) void reopen(kind);
  }, [kind, asked, opened, access, reopen]);
}

export type DevicePreview = ReturnType<typeof useDevicePreview>;

export function useDevicePreview(options: CaptureOptions = {}) {
  const [access, setAccess] = useState<Record<DeviceKind, Access>>({
    camera: "asking",
    microphone: "asking",
  });
  const [tracks, setTracks] = useState<Tracks>({});
  /** What is live now; the cleanup and the hand-over read it without waiting for a render. */
  const live = useRef<Tracks>({});
  /** The devices in use, as the browser reports them. */
  const [current, setCurrent] = useState<Record<DeviceKind, string>>({
    camera: "",
    microphone: "",
  });
  const [on, setOn] = useState<Record<DeviceKind, boolean>>({ camera: true, microphone: true });
  const onRef = useRef(on);
  onRef.current = on;
  const [level, setLevel] = useState(0);
  const { list, refresh } = useDeviceList();
  const capture = useRef(options);
  capture.current = options;
  /** What each device was last opened with, as JSON. */
  const opened = useRef<Partial<Record<DeviceKind, string>>>({});
  /** How many devices are being opened again. Their old tracks have ended. */
  const [opening, setOpening] = useState(0);
  /** Counts starts, so an answer that arrives after a retry or a close is thrown away. */
  const run = useRef(0);
  /** Counts each device's requests: answers can come out of order, and the last request wins. */
  const requests = useRef<Record<DeviceKind, number>>({ camera: 0, microphone: 0 });
  const context = useRef<AudioContext | null>(null);

  /** Keeps a track; `asked` is the device it was opened for, or "" for the browser's default. */
  const keep = useCallback(
    (kind: DeviceKind, track: LocalVideoTrack | LocalAudioTrack, asked: string) => {
      live.current = { ...live.current, [kind]: track };
      setTracks(live.current);
      // A browser may name the system default by an alias, so the device asked for is shown.
      const id = asked || (track.mediaStreamTrack.getSettings().deviceId ?? "");
      setCurrent((now) => ({ ...now, [kind]: id }));
    },
    [],
  );

  /**
   * Opens one device: the one asked for, else the remembered one, else the browser's default.
   * A device that is gone, or that will not open, falls back to the default; a refusal does not.
   */
  const open = useCallback(
    async (kind: DeviceKind, id?: string): Promise<void> => {
      const mine = run.current;
      const request = ++requests.current[kind];
      const late = () => mine !== run.current || request !== requests.current[kind];
      opened.current[kind] = JSON.stringify(capture.current[kind]);
      const wanted = id ?? rememberedDevice(kind);
      const create = (deviceId?: { exact: string }) =>
        kind === "camera"
          ? createLocalVideoTrack({ ...capture.current.camera, deviceId })
          : createLocalAudioTrack({ ...capture.current.microphone, deviceId });
      try {
        let track: LocalVideoTrack | LocalAudioTrack;
        let asked = wanted ?? "";
        try {
          track = await create(wanted ? { exact: wanted } : undefined);
        } catch (error) {
          if (!wanted || accessFromError(error) === "denied") throw error;
          track = await create();
          asked = "";
        }
        // A device that was off stays off when its source changes.
        if (!onRef.current[kind]) await track.mute();
        if (late()) {
          track.stop();
          return;
        }
        keep(kind, track, asked);
        setAccess((now) => ({ ...now, [kind]: "ready" }));
      } catch (error) {
        if (!late()) setAccess((now) => ({ ...now, [kind]: accessFromError(error) }));
      }
    },
    [keep],
  );

  const stopAll = useCallback(() => {
    run.current += 1;
    live.current.camera?.stop();
    live.current.microphone?.stop();
    live.current = {};
    setTracks({});
  }, []);

  /** Asks for both devices, on the first load and on Try again. */
  const start = useCallback(() => {
    stopAll();
    setAccess({ camera: "asking", microphone: "asking" });
    setOn({ camera: true, microphone: true });
    onRef.current = { camera: true, microphone: true };
    const mine = run.current;
    void Promise.all([open("camera"), open("microphone")]).then(() => {
      // Labels are given only now that the browser allowed a device.
      if (mine === run.current) refresh();
    });
  }, [open, refresh, stopAll]);

  useEffect(() => {
    start();
    return stopAll;
  }, [start, stopAll]);

  /** Closes a device and opens it again, or the one with this id. */
  const reopen = useCallback(
    async (kind: DeviceKind, id?: string) => {
      const old = live.current[kind];
      live.current = { ...live.current, [kind]: undefined };
      old?.stop();
      setOpening((count) => count + 1);
      await open(kind, id);
      setOpening((count) => count - 1);
    },
    [open],
  );

  const choose = useCallback(
    async (kind: DeviceKind, id: string) => {
      rememberDevice(kind, id);
      setCurrent((now) => ({ ...now, [kind]: id }));
      await reopen(kind, id);
    },
    [reopen],
  );

  useReopen("camera", options.camera, opened, access.camera, reopen);
  useReopen("microphone", options.microphone, opened, access.microphone, reopen);

  const toggle = useCallback(async (kind: DeviceKind) => {
    const track = live.current[kind];
    if (!track) return;
    const next = !onRef.current[kind];
    onRef.current = { ...onRef.current, [kind]: next };
    setOn(onRef.current);
    // Turning the camera off stops it, so its light goes out; turning it on opens it again.
    await (next ? track.unmute() : track.mute());
  }, []);

  // The level meter: the microphone through an analyser, read a few times a second.
  const microphone = tracks.microphone;
  const microphoneOn = on.microphone;
  useEffect(() => {
    if (!microphone || !microphoneOn) {
      setLevel(0);
      return;
    }
    const audio = new AudioContext();
    context.current = audio;
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    audio.createMediaStreamSource(new MediaStream([microphone.mediaStreamTrack])).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const timer = setInterval(() => {
      analyser.getByteTimeDomainData(samples);
      setLevel(Math.round(levelOf(samples) * 100) / 100);
    }, meterEvery);
    void audio.resume().catch(() => {});
    return () => {
      clearInterval(timer);
      if (context.current === audio) context.current = null;
      void audio.close().catch(() => {});
    };
  }, [microphone, microphoneOn]);

  /** A browser starts audio only after a click or key press; any in the setup counts. */
  const wake = useCallback(() => {
    void context.current?.resume().catch(() => {});
  }, []);

  /** Gives the room the tracks and stops owning them, so closing the setup leaves them live. */
  const handOver = useCallback((): StageMedia => {
    const media: StageMedia = {
      camera: live.current.camera,
      microphone: live.current.microphone,
      cameraId: selectedDevice(
        deviceChoices(list, "camera"),
        current.camera,
        rememberedDevice("camera"),
      ),
      microphoneId: selectedDevice(
        deviceChoices(list, "microphone"),
        current.microphone,
        rememberedDevice("microphone"),
      ),
    };
    live.current = {};
    return media;
  }, [list, current]);

  return {
    access,
    opening: opening > 0,
    tracks,
    current,
    on,
    level,
    list,
    start,
    choose,
    toggle,
    wake,
    handOver,
  };
}
