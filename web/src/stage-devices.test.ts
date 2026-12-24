import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accessFromError,
  type DeviceInfo,
  deviceChoices,
  deviceKeys,
  goLiveState,
  levelOf,
  rememberDevice,
  rememberedDevice,
  selectedDevice,
  setupState,
} from "./stage-devices.ts";

const info = (kind: string, deviceId: string, label = ""): DeviceInfo => ({
  kind,
  deviceId,
  label,
});

test("the choices of one kind are listed with readable labels", () => {
  const list = [
    info("videoinput", "c1", "Front camera"),
    info("audioinput", "default", "Default - Headset"),
    info("audioinput", "communications", "Communications - Headset"),
    info("audioinput", "m2", ""),
    info("audiooutput", "s1", "Speakers"),
    info("videoinput", "c2", "  "),
  ];
  assert.deepEqual(deviceChoices(list, "camera"), [
    { id: "c1", label: "Front camera" },
    { id: "c2", label: "Camera 2" },
  ]);
  assert.deepEqual(deviceChoices(list, "microphone"), [
    { id: "default", label: "Default - Headset" },
    { id: "m2", label: "Microphone 2" },
  ]);
  assert.deepEqual(deviceChoices([], "camera"), []);
});

test("the select shows the device in use, then the remembered one, then the first", () => {
  const choices = [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ];
  assert.equal(selectedDevice(choices, "b", "a"), "b");
  assert.equal(selectedDevice(choices, undefined, "b"), "b");
  // A device that is gone falls back to the first, which the browser lists as its default.
  assert.equal(selectedDevice(choices, "gone", "also-gone"), "a");
  assert.equal(selectedDevice(choices, "", null), "a");
  assert.equal(selectedDevice([], "a", "a"), "");
});

test("the level is 0 for silence, grows with the sound and stops at 1", () => {
  assert.equal(levelOf(new Uint8Array(0)), 0);
  assert.equal(levelOf(new Uint8Array(256).fill(128)), 0);
  const wave = (amplitude: number) =>
    Uint8Array.from({ length: 256 }, (_, i) => 128 + Math.round(amplitude * Math.sin(i / 4)));
  const quiet = levelOf(wave(8));
  const louder = levelOf(wave(32));
  assert.ok(quiet > 0, "a quiet sound shows");
  assert.ok(louder > quiet, "a louder one shows more");
  assert.equal(levelOf(Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 255 : 0))), 1);
});

test("a browser's failure to open a device reads as blocked, missing, busy or other", () => {
  const named = (name: string) => Object.assign(new Error("x"), { name });
  assert.equal(accessFromError(named("NotAllowedError")), "denied");
  assert.equal(accessFromError(named("SecurityError")), "denied");
  assert.equal(accessFromError(named("NotFoundError")), "missing");
  assert.equal(accessFromError(named("NotReadableError")), "busy");
  assert.equal(accessFromError(named("TypeError")), "error");
  assert.equal(accessFromError("nope"), "error");
  assert.equal(accessFromError(null), "error");
});

test("Join waits while the browser is asked and is open with both devices ready", () => {
  const asking = setupState({ camera: "asking", microphone: "ready" });
  assert.equal(asking.canJoin, false);
  assert.equal(asking.retry, false);
  assert.match(asking.reason, /Checking/);
  assert.deepEqual(setupState({ camera: "ready", microphone: "ready" }), {
    canJoin: true,
    retry: false,
    reason: "",
  });
});

test("with a microphone and no camera the person can join with audio only", () => {
  const state = setupState({ camera: "denied", microphone: "ready" });
  assert.equal(state.canJoin, true);
  assert.equal(state.retry, true);
  assert.match(state.reason, /camera is blocked.*site settings.*Try again.*audio only/);
  const missing = setupState({ camera: "missing", microphone: "ready" });
  assert.match(missing.reason, /No camera was found.*audio only/);
  const video = setupState({ camera: "ready", microphone: "missing" });
  assert.equal(video.canJoin, true);
  assert.match(video.reason, /No microphone was found.*video only/);
});

test("with neither device Join stays closed and the reason says what to do", () => {
  const blocked = setupState({ camera: "denied", microphone: "denied" });
  assert.equal(blocked.canJoin, false);
  assert.equal(blocked.retry, true);
  assert.match(blocked.reason, /camera and microphone are blocked.*site settings.*Try again/);
  assert.match(
    setupState({ camera: "missing", microphone: "missing" }).reason,
    /No camera or microphone/,
  );
  const mixed = setupState({ camera: "busy", microphone: "denied" });
  assert.equal(mixed.canJoin, false);
  assert.match(mixed.reason, /camera would not start.*microphone is blocked/);
});

test("the chosen devices are remembered, and storage that fails is ignored", () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  assert.equal(rememberedDevice("camera", storage), null);
  rememberDevice("camera", "c1", storage);
  rememberDevice("microphone", "m1", storage);
  assert.equal(rememberedDevice("camera", storage), "c1");
  assert.equal(rememberedDevice("microphone", storage), "m1");
  assert.deepEqual([...kept.keys()].sort(), Object.values(deviceKeys).sort());
  assert.ok(Object.values(deviceKeys).every((key) => key.startsWith("zaal-")));
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(rememberedDevice("camera", broken), null);
  assert.doesNotThrow(() => rememberDevice("camera", "c1", broken));
});

test("a stream from the browser needs the camera and can do without the microphone", () => {
  const ready = { canJoin: true, retry: false, reason: "" };
  assert.deepEqual(goLiveState({ camera: "ready", microphone: "ready" }), ready);
  assert.equal(goLiveState({ camera: "ready", microphone: "asking" }).canJoin, false);
  const silent = goLiveState({ camera: "ready", microphone: "denied" });
  assert.equal(silent.canJoin, true);
  assert.match(silent.reason, /microphone is blocked.*go live without sound/);
  const blind = goLiveState({ camera: "missing", microphone: "ready" });
  assert.equal(blind.canJoin, false);
  assert.equal(blind.retry, true);
  assert.match(blind.reason, /No camera was found/);
  assert.match(goLiveState({ camera: "denied", microphone: "denied" }).reason, /are blocked/);
});
