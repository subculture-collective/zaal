import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Track } from "livekit-client";
import {
  api,
  canModerate,
  caption,
  guestPath,
  hasPicture,
  hostMutedNote,
  leftNote,
  muteGuest,
  removeConsequence,
  removeGuest,
  removeQuestion,
  type StageTile,
  stateNote,
  type Who,
  withMuted,
  withoutTrack,
  withTrack,
} from "./stage-room.ts";

const track = (kind: "video" | "audio") => ({ kind }) as unknown as Track;
const who = (identity: string, role?: string, name?: string): Who => ({
  identity,
  name,
  attributes: role ? { role } : {},
});

test("a tile is named after the person, their role and whether it is you", () => {
  const tile = (extra: Partial<StageTile>): StageTile => ({
    identity: "id-1",
    name: "ann",
    role: "",
    local: false,
    cameraOff: false,
    micMuted: false,
    ...extra,
  });
  assert.equal(caption(tile({})), "ann");
  assert.equal(caption(tile({ role: "guest" })), "ann (guest)");
  assert.equal(caption(tile({ role: "streamer", local: true })), "ann (streamer), you");
});

test("a tile is made on a participant's first track and takes the rest", () => {
  const video = track("video");
  const audio = track("audio");
  let tiles = withTrack([], video, who("a", "guest", "Ann"), false);
  assert.deepEqual(tiles, [
    {
      identity: "a",
      name: "Ann",
      role: "guest",
      local: false,
      cameraOff: false,
      micMuted: false,
      video,
    },
  ]);
  tiles = withTrack(tiles, audio, who("a", "guest", "Ann"), false);
  assert.equal(tiles.length, 1);
  assert.equal(tiles[0]?.audio, audio);
  assert.equal(tiles[0]?.video, video);
});

test("a participant without a name shows their identity", () => {
  const [tile] = withTrack([], track("video"), who("anon-7"), false);
  assert.equal(tile?.name, "anon-7");
});

test("your own microphone makes a tile but is never played back", () => {
  const tiles = withTrack([], track("audio"), who("me", "streamer", "Me"), true);
  assert.equal(tiles.length, 1);
  assert.equal(tiles[0]?.audio, undefined);
  assert.equal(tiles[0]?.local, true);
});

test("a track taken away leaves its tile", () => {
  const video = track("video");
  const audio = track("audio");
  const tiles = withTrack(withTrack([], video, who("a"), false), audio, who("a"), false);
  const left = withoutTrack(tiles, audio);
  assert.equal(left.length, 1);
  assert.equal(left[0]?.audio, undefined);
  assert.equal(left[0]?.video, video);
});

test("a muted camera or microphone is marked on its person's tile only", () => {
  const video = track("video");
  let tiles = withTrack(withTrack([], video, who("a"), false), track("audio"), who("b"), false);
  tiles = withMuted(tiles, "a", "video", true);
  assert.equal(tiles[0]?.cameraOff, true);
  assert.equal(tiles[0]?.micMuted, false);
  assert.equal(tiles[1]?.cameraOff, false);
  tiles = withMuted(withMuted(tiles, "b", "audio", true), "a", "video", false);
  assert.equal(tiles[0]?.cameraOff, false);
  assert.equal(tiles[1]?.micMuted, true);
  // A mark for someone with no tile yet changes nothing.
  assert.deepEqual(withMuted(tiles, "nobody", "video", true), tiles);
});

test("a tile shows a picture only with a camera that is on, and says what is off", () => {
  const base: StageTile = {
    identity: "a",
    name: "Ann",
    role: "guest",
    local: false,
    cameraOff: false,
    micMuted: false,
  };
  const video = track("video");
  assert.equal(hasPicture(base), false);
  assert.equal(hasPicture({ ...base, video }), true);
  assert.equal(hasPicture({ ...base, video, cameraOff: true }), false);
  assert.equal(stateNote({ ...base, video }), "");
  assert.equal(stateNote(base), "camera off");
  assert.equal(stateNote({ ...base, video, cameraOff: true }), "camera off");
  assert.equal(
    stateNote({ ...base, video, cameraOff: true, micMuted: true }),
    "camera off, microphone muted",
  );
  assert.equal(stateNote({ ...base, micMuted: true }), "camera off, microphone muted");
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("api returns the reply, or throws the server's message", async () => {
  globalThis.fetch = (async () => Response.json({ room: "r" })) as typeof fetch;
  assert.deepEqual(await api("POST", "/x"), { room: "r" });
  globalThis.fetch = (async () =>
    Response.json(
      { error: "this invite is unknown, revoked or expired" },
      { status: 403 },
    )) as typeof fetch;
  await assert.rejects(api("POST", "/x", {}), /this invite is unknown, revoked or expired/);
  globalThis.fetch = (async () =>
    new Response("nope", { status: 502, statusText: "Bad Gateway" })) as typeof fetch;
  await assert.rejects(api("GET", "/x"), /502 Bad Gateway/);
});

const tileOf = (extra: Partial<StageTile>): StageTile => ({
  identity: "id",
  name: "ann",
  role: "guest",
  local: false,
  cameraOff: false,
  micMuted: false,
  ...extra,
});

test("only the streamer may mute or remove, and only a guest who is not themselves", () => {
  const host = tileOf({ identity: "user-1", role: "streamer", local: true });
  const guest = tileOf({});
  assert.equal(canModerate(host, guest), true);
  assert.equal(canModerate(host, host), false);
  // Another streamer's tile, the mixer and anyone with no role are not guests.
  assert.equal(canModerate(host, tileOf({ role: "streamer" })), false);
  assert.equal(canModerate(host, tileOf({ role: "compositor" })), false);
  assert.equal(canModerate(host, tileOf({ role: "" })), false);
  // A guest sees no controls, on anyone's tile.
  assert.equal(canModerate(tileOf({ local: true }), guest), false);
  assert.equal(canModerate(tileOf({ local: true }), host), false);
  // Before the page knows who you are there are none.
  assert.equal(canModerate(undefined, guest), false);
  // A remote streamer is never "me".
  assert.equal(canModerate(tileOf({ role: "streamer" }), guest), false);
});

test("the page says why a guest left", () => {
  assert.equal(leftNote(true), "The host removed you from the stage");
  assert.equal(leftNote(false), "left the stage");
  assert.equal(hostMutedNote, "The host muted your microphone");
});

test("removing a guest asks by name and says the invite goes too", () => {
  assert.equal(removeQuestion("guest_b"), "Remove guest_b from the stage?");
  assert.match(removeConsequence, /invite link they used stops working/);
  assert.match(removeConsequence, /Other guests on stage stay/);
});

test("a guest's address names the room and the identity, escaped", () => {
  assert.equal(guestPath("alice", "guest-ab-cd"), "/api/stage/rooms/alice/guests/guest-ab-cd");
  assert.equal(guestPath("a/b", "x y?"), "/api/stage/rooms/a%2Fb/guests/x%20y%3F");
});

test("mute and remove call the control plane's routes", async () => {
  const calls: [string, string | undefined][] = [];
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    calls.push([`${init?.method} ${path}`, init?.body as string | undefined]);
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  await muteGuest("alice", "guest-1");
  await removeGuest("alice", "guest-1");
  assert.deepEqual(calls, [
    ["POST /api/stage/rooms/alice/guests/guest-1/mute", undefined],
    ["DELETE /api/stage/rooms/alice/guests/guest-1", undefined],
  ]);
  globalThis.fetch = (async () =>
    Response.json(
      { error: "only the host of a stage can mute or remove its guests" },
      { status: 403 },
    )) as typeof fetch;
  await assert.rejects(removeGuest("alice", "guest-1"), /only the host of a stage/);
});
