# Newsroom features in Zaal: integration plan

Status: draft, 2026-12-17. Read against newsroom at commit `778ae5e`
(2026-12-16) and Zaal at `c49819b`. Both projects move quickly; recheck the
facts below before each phase starts.

## 1. Goal

[newsroom](https://github.com/mapletakes/newsroom) is a tool for news and
politics react streamers on Twitch. Viewers drop links in chat, moderators
triage them, and the streamer works through an ordered deck on stream. Claude
writes a summary of each link and flags credibility, copyright (DMCA) risk and
graphic content. After the show the played list becomes show notes.

This plan brings that workflow into Zaal as a native feature, so a Zaal
streamer gets it without Twitch, Supabase or a second sign-in.

### Targets

- A viewer's `!submit <link>` in Zaal chat reaches the moderators' triage
  queue within 2 s.
- A moderator approves an item in one keystroke, and the streamer's deck shows
  it within 1 s.
- Setting an item as now playing updates the OBS overlay within 1 s and marks a
  chapter on the broadcast's recording.
- The AI summary of an approved article is ready within 15 s of approval.
- After the show the streamer exports show notes whose timestamps open the
  recording at the right moment.

### Out of scope

- Running newsroom itself beside Zaal. It is built on Next.js, Supabase,
  Vercel, Upstash and Twitch EventSub, none of which Zaal uses, and it has its
  own accounts. We port the features, not the app.
- Twitch support of any kind: EventSub, Twitch OAuth, badges, stream markers,
  hype trains and Twitch's suspicious-user feed.
- The features listed as deferred or dropped in section 2.

## 2. What newsroom has, and what we do with it

| newsroom feature | Zaal today | Plan |
|---|---|---|
| Link submission from chat (`!submit`), with dedup | Link previews and link holding in chat; no queue | **Port** (phase A) |
| Moderator triage: approve, reject, notes, trigger warnings, reorder, segments | Moderator console for chat only | **Port** (phase B) |
| Streamer deck with now playing | Producer desk (`desk.html`) | **Port** into the producer desk (phase B) |
| Now-playing OBS overlay, with a trigger-warning bar | Chat, alerts and goals overlays, paired by single-use code | **Port** (phase B) |
| `!video` reply and "post to chat" | Zaal bot sender exists in chat admission | **Port** (phase B) |
| Extraction per kind: article, YouTube, X, TikTok, Instagram, Reddit, Twitch | OpenGraph previews through a guarded fetch client | **Port**, in Go (phase B) |
| AI summary, credibility, topics, DMCA risk, content warning | No model in Zaal | **Port** (phase C); needs owner decisions 7.2 to 7.4 |
| Related coverage (Brave Search) | None | **Port, optional** (phase C); owner decision 7.5 |
| Twitch stream markers when an item opens | Recordings carry wall-clock capture times; no chapters | **Adapt**: chapters on Zaal recordings (phase D) |
| Show notes (Markdown, JSON) and Discord webhook | None | **Port**, with recording links (phase D) |
| Questions (`!question`), with on-screen question | None | **Port** (phase E) |
| Raffles (`!enter`) | None | **Port** (phase E) |
| Shelves: saved, shareable link lists, send to deck | Clip lists only | **Port** (phase E) |
| Quick-add token, bookmarklet, browser extension | None | **Port** the token and bookmarklet (phase E); extension later |
| Moderator availability board | None | **Port** (phase E) |
| Page archives (frozen copies served from our domain) | None | **Defer**: republishing third-party pages under zaal.subcult.tv carries copyright risk. Link to the Wayback Machine instead |
| Suspicious-user log, chatter flags, cross-channel flag network, share links | Reports, audit log, bans, time-outs | **Defer**: built on a Twitch-only signal, and sharing chatter evidence across channels is a platform trust-and-safety decision, not a deck feature |
| Raid log and raid picker | Zaal has no raids | **Defer** until Zaal has raids of its own |
| Stream control: Streamlabs relay, hype-train rules, media library | Own mixer and compositor; no hype trains | **Defer**; a later "event rules" feature could drive compositor layers from Zaal events |
| Themes | Zaal has its own theme picker | **Drop** |

## 3. Design

All new server code lives in one new controld package, `control/deck`, with
its own goose migrations and `Routes(mux)`, like `control/report` and
`control/vod`. The web pages are React pages in `web/`, in the existing shell.
Nothing needs a new service or unit.

### 3.1 Who can do what

Zaal roles are platform-wide: `moderator` today means a moderator of every
channel (`control/auth/auth.go`, `control/chat/proxy.go`). A streamer's deck
needs helpers chosen by that streamer, so the deck adds per-channel grants:

- `deck_helpers(channel_id, user_id, can_triage, can_set_now_playing, can_curate)`,
  set by the channel's streamer on the account page.
- The channel's streamer and admins can do everything. Platform moderators can
  triage on any channel, matching their chat powers.
- A helper gets no chat moderation powers. Per-channel chat moderators are a
  separate question (decision 7.6).

### 3.2 Chat intake

chatd already parses streamer-defined commands (`control/chat/commands.go`).
It gains built-in deck commands, each off until the streamer turns it on:

| Command | Effect | Who may use it |
|---|---|---|
| `!submit <links>` (prefix configurable, or any link when the prefix is empty) | Queues each link | Everyone, or followers only, by channel setting |
| `!question <text>` | Queues a question (phase E) | Same setting; 1 per 20 s per user |
| `!enter` (configurable) | Enters the open raffle (phase E) | Everyone, or followers only |
| `!video` | The Zaal bot replies with the now-playing title and link | Everyone; 15 s cooldown per channel |

Only messages that pass every chat check count. A banned, timed-out or
screened message never reaches the deck. A held message counts once a
moderator approves it.

chatd publishes each deck command to a JetStream stream `DECK_INTAKE`
(subject `deck.<channel>`), with the chat message ID as the NATS message ID so
a retry cannot queue the same link twice. controld reads it through a durable
consumer. This survives a controld restart, and it does not depend on the chat
fan-out, which samples above 30 messages a second.

Links are found with newsroom's rule: `https?://` up to whitespace, with
trailing `.,;:!?)]` removed. A message adds at most 5 links.

### 3.3 Queue and deck

Tables, in `control/deck/migrations`:

- `deck_items`: channel, status (`pending`, `approved`, `rejected`,
  `played`), kind, `url`, `normalized_url`, title, description, thumbnail,
  publisher, author, duration, published time, the enrichment fields (3.5),
  submitter user ID and display name, the raw message, moderator notes,
  trigger warning, prep note, title override, position, segment, approver,
  and the approved, played and on-screen times.
- `deck_segments(channel_id, name, position, collapsed)`.
- `deck_settings(channel_id, ...)`: commands, who may submit, duplicates
  allowed, AI on or off, chapter on open.

Dedup follows newsroom: a link whose normalized URL is already pending or
approved on that channel adds its submitter to the existing item instead of a
new row. Played and rejected items never absorb new ones.

Pages:

- **Triage** (new tab on `moderate.html`): pending items newest first, with
  approve, reject, notes, trigger warning and segment, all from the keyboard.
- **Deck** (new panel in the producer desk, `desk.html`): approved items in a
  drag-sorted list grouped by segment, one item open at a time, now playing,
  and a phone layout.

Updates reach open pages through the existing channel event bus
(`control/internal/events`, Centrifugo `events:<owner>`), as new event types
`deck.changed` and `deck.now_playing`. The event carries no item contents, only
a nudge to refetch, so a viewer who subscribes to the channel's events learns
nothing private.

### 3.4 Extraction

`control/deck/extract` ports newsroom's per-kind extractors to Go:

- Kind detection: article, YouTube video, short and playlist, X, TikTok,
  Instagram, Reddit, Twitch clip and VOD, and Zaal's own clips and recordings,
  which are read from our database with no fetch.
- Articles: OpenGraph plus a Go port of Mozilla Readability for the body text.
- YouTube: oEmbed, plus the YouTube Data API when a key is set, and captions
  when available, first 8,000 characters.
- X, TikTok and Reddit: their public oEmbed endpoints.

Every fetch goes through `preview.PublicClient()`
(`control/preview/preview.go`): public IPv4 addresses only, ports 80 and 443,
checked at connect time, at most 5 redirects. We add no second fetch client.
Pending items get extraction only; the AI step waits for approval, as in
newsroom, so spam links cost nothing.

### 3.5 AI enrichment

On approval, controld sends the extracted text (at most 5,500 characters) to
the model and stores:

- `summary`: 3 to 5 neutral sentences.
- `credibility`: one of mainstream, partisan-left, partisan-right, tabloid,
  trade, blog, social, unknown.
- `topics`: 3 to 6 short tags.
- `dmca_risk`: low, medium or high. The stored value is the higher of the
  model's answer and a fixed host list (studio, league and label sites high).
- `content_warning`: true only when the item likely shows graphic violence or
  death.

Unlike newsroom, the model never fetches the page itself. We fetch through our
guarded client and send the text, so one fetch path covers everything and the
model sees exactly what the moderators saw.

Failures (no key, refusal, unparseable answer) leave the AI fields empty and
keep the host-list DMCA value. The deck shows "No summary" and works without
them. Each call is metered per channel against a monthly budget the admin
sets; when it runs out, enrichment stops until the next month.

The DMCA rating is advice to the streamer, not a ruling. The deck says so.

### 3.6 Chapters and show notes

newsroom marks the Twitch stream when an item opens. Zaal can do better,
because recordings already carry wall-clock capture times:

- Setting an item as now playing writes a chapter (`vod_chapters`: broadcast,
  offset, title, item) on the live broadcast.
- The recording page lists chapters and seeks to them; the seek bar shows
  them as ticks.
- Show notes (`GET /api/channels/{channel}/deck/notes?format=md|json`) list
  the played items with summary and a link that opens the recording at that
  chapter.
- The Discord export posts the same list to an incoming webhook. The webhook
  URL must be `https://discord.com/api/webhooks/<id>/<token>`, is stored
  encrypted with a key file like `/etc/switch-tv/control/two-factor-key`, and
  is never sent back to the browser. Messages split at 2,000 characters.

### 3.7 Overlay

`deck-overlay.html` is an OBS browser source paired through the existing
single-use code flow (`/api/channel/events/{token,pair,source}`), not a token
in the URL. It shows the now-playing item, the trigger-warning bar, an
optional "up next" line and, in phase E, the on-screen question. Like the chat
overlay, it is plain DOM under the size budget in `make check-web`.

### 3.8 Phase E features

- **Questions**: a triage list like links, with approve, answered, and "show
  on overlay".
- **Raffles**: 15 s to 1 h, 1 to 50 winners, optional followers-only, drawn
  with `crypto/rand`, re-roll, and a winner announcement from the Zaal bot.
- **Shelves**: saved link lists with segments and notes, shareable by an
  unguessable link, importable as a copy, sendable to the deck. Extraction
  only; the AI runs when an item reaches the deck.
- **Quick add**: a personal token (`zq_…`, shown once, stored hashed) for a
  bookmarklet that adds the current page to the deck or a shelf. Rate limited
  to 20 a minute.
- **Moderator status**: green, yellow or red with a note, reset after
  6 hours, shown on the deck.

## 4. Delivery

One roadmap issue under the master roadmap (#271), one work issue per row, one
PR per work issue, each closing its issue. `make check-web` and the touched
e2e specs stay green.

| # | Work | Size | After |
|---|---|---|---|
| A1 | `control/deck` package, migrations, settings API, deck helpers | M | — |
| A2 | Deck commands in chatd, `DECK_INTAKE` stream, controld consumer, dedup | M | A1 |
| B1 | Extraction per kind through `preview.PublicClient()` | M | A1 |
| B2 | Triage tab on the moderator page | M | A2, B1 |
| B3 | Deck panel in the producer desk, now playing, event types | M | B2 |
| B4 | Now-playing overlay | S | B3 |
| B5 | `!video` and "post to chat" from the Zaal bot | S | B3 |
| C1 | AI enrichment on approve, budget and usage meter | M | B2; decisions 7.2 to 7.4 |
| C2 | Related coverage | S | C1; decision 7.5 |
| D1 | Chapters on recordings, live and after | M | B3 |
| D2 | Show notes and Discord export | S | D1 |
| E1 | Questions and on-screen question | M | B4 |
| E2 | Raffles | S | A2 |
| E3 | Shelves | M | B3 |
| E4 | Quick-add token and bookmarklet | S | E3 |
| E5 | Moderator status | S | B3 |

Phases A and B give a usable deck without any paid service. C and D can run in
parallel after B. E items are independent of each other.

### Deploying

Every phase changes controld, and phase A changes chatd, so each needs
`deploy/tv/install.sh`, which restarts every app unit and cuts live streams.
Install only when `/api/directory` lists no live channel, run
`switch-tv-backup` first, and record the release in the Kvant briefing as
earlier releases were. Changes to `web/dist` alone can be swapped in while a
channel is live.

## 5. Data and privacy

What the deck keeps about viewers: the submitter's user ID and display name,
the text of the message that carried the link, question text, and raffle
entries.

- Rejected items and their messages are deleted after 7 days; closed raffles'
  entries after 30 days. A daily pass in controld's existing hourly loop does
  this.
- When a viewer deletes their account, their submissions, questions and
  entries keep only "deleted user".
- When a streamer deletes their account, their deck, shelves, notes and
  settings go with it (`ON DELETE CASCADE`).
- With AI on, link text goes to the model provider. With related coverage on,
  link titles go to Brave. The viewer guide's privacy section and the site docs
  say so before the feature ships, and both are off by default per channel.

## 6. Reuse and licence

newsroom is MIT-licensed (copyright 2026 The Broadside). Most of this plan
reimplements its behaviour in Go and React, which needs no notice. Where we
carry over text or data closely (the enrichment prompt, the DMCA host list,
the link rule, kind detection), we add newsroom's copyright and licence to a
`THIRD_PARTY_NOTICES.md` in the same PR.

## 7. Decisions

Recorded 2026-12-17, as recommendations for the owner to confirm:

1. Port the features into controld and the Zaal web app; do not run newsroom
   alongside Zaal (section 1).
2. Chat intake goes through a JetStream stream, not the sampled chat fan-out
   (3.2).
3. The model reads text we fetched; it never fetches pages itself (3.5).

Open, for the owner:

1. Approve the plan and its scope, including the deferred items in section 2.
2. Model provider for enrichment: the Claude API (recommended:
   `claude-haiku-5-5`, the same tier newsroom uses), or a local model through
   Kvant's Ollama, which costs nothing per call but writes weaker summaries and
   competes with HeatMap for CPU.
3. Who pays for the model: a platform-wide monthly budget, or per-channel
   budgets. The plan meters per channel either way.
4. Whether AI enrichment is available to every streamer or only to channels an
   admin enables.
5. Whether to buy a Brave Search API key for related coverage (C2), or skip C2.
6. Whether Zaal should also gain per-channel chat moderators. The deck does not
   need them (3.1), but streamers will expect the helpers they pick for the deck
   to moderate chat too.

## 8. Sources

- newsroom at `778ae5e`: `README.md`, `lib/enrich.ts`, `lib/submit-url.ts`,
  `lib/url.ts`, `lib/safe-fetch.ts`, `lib/discord.ts`, `lib/raffle.ts`,
  `app/api/twitch/eventsub/route.ts`, `supabase/migrations/`,
  `app/privacy/page.tsx`.
- Zaal: [architecture-plan.md](architecture-plan.md),
  [control/README.md](../control/README.md),
  [deploy/chat/README.md](../deploy/chat/README.md),
  `control/chat/{commands,review,batch,proxy}.go`,
  `control/preview/preview.go`, `control/internal/events`.
