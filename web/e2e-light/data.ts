// Synthetic channels, one past broadcast and one clip. Nothing here names a real person, and
// every time is fixed so the pages read the same on every run.

import type { ReplayMessage } from "../chat/replay.ts";
import type { Clip } from "../src/clips.ts";
import type { Channel } from "../src/components/Directory.tsx";
import type { Recording } from "../src/past.ts";

export const channels: Channel[] = [
  {
    name: "alice",
    broadcast: "alice.hang",
    viewers: 42,
    started_at: "2026-01-15T17:00:00Z",
    title: "Building a synth",
    category: "Music",
    tags: ["synth", "chill"],
    language: "en",
    mature: false,
  },
  {
    name: "bruno",
    broadcast: "bruno.hang",
    viewers: 7,
    started_at: "2026-01-15T19:00:00Z",
    title: "Speedrun practice",
    category: "Games",
    tags: ["speedrun"],
    language: "de",
    mature: false,
  },
  {
    name: "cleo",
    broadcast: "cleo.hang",
    viewers: 19,
    started_at: "2026-01-15T18:00:00Z",
    title: "Late night drawing",
    category: "Art",
    tags: ["chill"],
    language: "fr",
    mature: false,
  },
];

/** alice's past broadcast: the 12 s of test pattern and tone in media/. */
export const recording: Recording = {
  id: "20260110T180000Z",
  started_at: "2026-01-10T18:00:00Z",
  duration_ms: 12_000,
  playlist: "/api/vods/alice.hang/20260110T180000Z/index.m3u8",
  views: 12,
  title: "Synth building, part one",
  category: "Music",
};

export const clip: Clip = {
  id: "abcdefghijkl",
  broadcast: "alice.hang",
  recording: recording.id,
  by: "bruno",
  started_at: recording.started_at,
  duration_ms: 4_000,
  created_at: "2026-01-11T10:00:00Z",
  playlist: "/api/clips/abcdefghijkl/index.m3u8",
  page: "/clips/abcdefghijkl",
  views: 3,
  title: "First oscillator",
};

/** What the chat received while the recording was made. */
export const replay: ReplayMessage[] = [
  {
    id: "m1",
    user_id: "u2",
    user: "bruno",
    text: "hello from the replay",
    color: "",
    badges: [],
    received_at_ms: Date.parse("2026-01-10T18:00:00Z"),
  },
];
