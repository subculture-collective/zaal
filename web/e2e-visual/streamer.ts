// A signed-in streamer, alice, who is live, for the account page and the producer desk. These
// answers come before the light suite's signed-out ones; anything not here falls through to
// those, so a request with no answer in either still fails the test.

import type { Page } from "@playwright/test";
import { chatSocket } from "../e2e-light/api.ts";
import { recording } from "../e2e-light/data.ts";
import { defaultStyle } from "../src/alert-settings.ts";

const answers: Record<string, unknown> = {
  "GET /api/me": { email: "alice@example.test", name: "alice", role: "streamer" },
  "GET /api/me/follow-alerts": { alerts: [], unread: 0 },
  "GET /api/follows": { channels: [] },
  "GET /api/chat/token": { token: "visual", name: "alice" },

  // The account page, and the channel settings on the desk.
  "GET /api/stream-key": {
    broadcast: "alice.hang",
    created_at: "2026-01-02T09:30:00Z",
    ingest: { srt: "srt://ingest.example.test:4710", rtmp: "rtmp://ingest.example.test/live" },
  },
  "GET /api/me/sessions": {
    sessions: [
      {
        id: "s1",
        device: "Firefox on Linux",
        created_at: "2026-01-14T09:00:00Z",
        last_used_at: "2026-01-15T19:00:00Z",
        current: true,
      },
    ],
  },
  "GET /api/me/two-factor": { available: true, enabled: false, backup_codes_left: 0 },
  "GET /api/passkeys": { passkeys: [] },
  "GET /api/me/points": { follow_bonus: 50, first_chat: 10, watch_award: 5, hourly_cap: 60 },
  "GET /api/me/deck": {
    ai_granted: false,
    ai_enabled: false,
    settings: {
      enabled: true,
      followers_only: false,
      allow_duplicates: false,
      chapter_on_open: false,
      command: "!link",
    },
    helpers: [],
  },
  "GET /api/me/deck/quick-add": { active: false, ready: true, channel: "alice" },

  // The producer desk.
  "GET /api/me/roles": {
    roles: [
      {
        name: "bruno",
        role: "moderator",
        changed_at: "2026-01-12T18:00:00Z",
        can_triage: false,
        can_set_now_playing: false,
        can_curate: false,
      },
    ],
  },
  "GET /api/channel/streams": { streams: [] },
  "GET /api/channel/playback": { streams: [] },
  "GET /api/channel/sources": { total: [], streams: [] },
  "GET /api/highlights": { highlights: [] },
  "GET /api/channel/recording-retention": {
    days: 14,
    platform_days: 30,
    warn: true,
    recordings: {},
    soon: [],
  },
  "GET /api/channel/followers": {
    total: 3,
    hidden: 1,
    matches: 2,
    page_size: 50,
    followers: [
      { name: "river", followed_at: "2026-01-15T19:58:00Z" },
      { name: "bruno", followed_at: "2026-01-10T18:00:00Z" },
    ],
  },
  "GET /api/channel/clip-settings": { enabled: true, who: "followers", follow_days: 7 },
  "GET /api/channel/stats": {
    live: true,
    seconds: 4327,
    viewers: 12,
    follows: 3,
    ingest: { state: "healthy", kbps: 4500 },
  },
  "GET /api/channel/markers": {
    live: true,
    markers: [{ at: "2026-01-15T19:42:10Z", description: "First patch that works" }],
  },
  "GET /api/channel/events": {
    events: [
      // Times in microseconds, shortly before the fixed clock.
      { id: "e1", at: Date.parse("2026-01-15T19:58:00Z") * 1000, type: "follow", value: "River" },
      { id: "e2", at: Date.parse("2026-01-15T19:51:00Z") * 1000, type: "follow" },
      {
        id: "e3",
        at: Date.parse("2026-01-15T19:30:00Z") * 1000,
        type: "redemption",
        value: "bruno redeemed Hydrate",
      },
      { id: "e4", at: Date.parse("2026-01-15T19:00:00Z") * 1000, type: "live" },
    ],
  },
  // Nothing unread, so the bell carries no count in the pictures.
  "GET /api/channel/events/away": { events: [], seen: 0, unread: 0 },
  "GET /api/channel/alerts": {
    alerts: {
      follow: {
        enabled: true,
        seconds: 6,
        message: "",
        image: "",
        sound: "",
        volume: 100,
        style: defaultStyle,
        randomize: false,
        variants: [],
      },
      raid: {
        enabled: true,
        seconds: 6,
        message: "",
        image: "",
        sound: "",
        volume: 100,
        style: defaultStyle,
        randomize: false,
        variants: [],
      },
      redemption: {
        enabled: true,
        seconds: 6,
        message: "",
        image: "",
        sound: "",
        volume: 100,
        style: defaultStyle,
        randomize: false,
        variants: [],
      },
      clip: {
        enabled: true,
        seconds: 6,
        message: "",
        image: "",
        sound: "",
        volume: 100,
        style: defaultStyle,
        randomize: false,
        variants: [],
      },
      poll: {
        enabled: false,
        seconds: 6,
        message: "",
        image: "",
        sound: "",
        volume: 100,
        style: defaultStyle,
        randomize: false,
        variants: [],
      },
      goal: {
        enabled: false,
        seconds: 6,
        message: "",
        image: "",
        sound: "",
        volume: 100,
        style: defaultStyle,
        randomize: false,
        variants: [],
      },
    },
  },
  "GET /api/channel/mix": { scenes: true, alerts: true, ticker: false, names: true },
  "GET /api/channel/presentation": { screen: "" },
  "GET /api/channel/raid": { accept: "all", pending: null },
  "GET /api/channel/raid-log": { channels: [], recent: [] },
  "POST /api/channel/events/token": {
    token: "visual",
    channel: "events:alice",
    expires_at: "2026-01-15T21:00:00Z",
  },
  "GET /api/channels/alice/goals": {
    kind: "followers",
    label: "Follower goal",
    current: 0,
    target: 10,
    followers: 3,
    items: ["New synth on Friday"],
  },
  "GET /api/channels/alice/deck": {
    questions: [],
    items: [],
    can_curate: true,
    can_set_now_playing: true,
  },
  "GET /api/channels/alice/deck/availability": [],
  "GET /api/channels/alice/shelves": { shelves: [], can_send: true },
  "GET /api/channels/alice/media": { items: [], canUpload: true },
  "GET /api/channels/alice/mix-rules": [],
  "GET /api/channels/alice/points/manage": { owner: true },
  "GET /api/channels/alice/rewards": [],
  "GET /api/me/redemptions": [],
  "GET /api/me/cliproom": { open: false, automatic: false, ends_at: null },
  "GET /api/me/cliproom/items": [],
  "GET /api/giveaways/alice/history": [],
  "GET /api/safety/groups": [],
};

export async function signInAsStreamer(page: Page) {
  await page.route("**/api/**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    // alice's past broadcasts; her playlists and media stay with the light fixtures.
    if (pathname === "/api/vods" && searchParams.has("broadcast")) {
      return route.fulfill({ json: { recordings: [recording] } });
    }
    const answer = answers[`${route.request().method()} ${pathname}`];
    if (answer === undefined) return route.fallback();
    return route.fulfill({ json: answer });
  });
  await chatSocket(page, {
    "chat:catches": [],
    "chat:history": {
      messages: [],
      room: { slow_seconds: 0, followers_only: false, followers_seconds: 0, emote_only: false },
    },
    "chat:raidmode": {},
    "chat:commands": { prefix: "!", lines: "" },
    "chat:moderators": ["bruno"],
    "chat:pending": { messages: [], hold_links: false },
  });
}
