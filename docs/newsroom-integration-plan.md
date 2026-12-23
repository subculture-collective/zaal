# Newsroom features in Zaal: integration plan

Status: owner decisions recorded 2026-12-17. Read against newsroom at commit
`778ae5e` (2026-12-16) and Zaal at `c49819b`. Both projects move quickly;
recheck the facts below before each phase starts.

## 1. Goal

[newsroom](https://github.com/mapletakes/newsroom) is a tool for news and
politics react streamers on Twitch. Viewers drop links in chat, moderators
triage them, and the streamer works through an ordered deck on stream. A model
writes a summary of each link and flags credibility, copyright (DMCA) risk and
graphic content. After the show the played list becomes show notes. Around the
deck it has a suspicious-chatter log with flags shared between channels, a raid
log, and stream control through Streamlabs.

This plan brings all of that into Zaal as native features, so a Zaal streamer
gets them without Twitch, Supabase or a second sign-in. Only page archives are
deferred.

### Targets

- A viewer's `!submit <link>` in Zaal chat reaches the moderators' triage
  queue within 2 s.
- A moderator approves an item in one keystroke, and the streamer's deck shows
  it within 1 s.
- Setting an item as now playing updates the OBS overlay within 1 s and marks a
  chapter on the broadcast's recording.
- On a channel with AI turned on, the summary of an approved article is ready
  within 15 s of approval.
- After the show the streamer exports show notes whose timestamps open the
  recording at the right moment.
- A raid moves the raiding channel's viewers to the target channel within 5 s.
- A stream-control rule changes the streamer's mix within 2 s of its trigger.

### Out of scope

- Running newsroom itself beside Zaal. It is built on Next.js, Supabase,
  Vercel, Upstash and Twitch EventSub, none of which Zaal uses, and it has its
  own accounts. We port the features, not the app.
- Twitch support of any kind: EventSub, Twitch OAuth, badges, stream markers,
  hype trains and Twitch's suspicious-user feed. Where newsroom relies on a
  Twitch signal, the plan uses a Zaal signal instead.
- Streamlabs. Zaal has its own mix and compositor, so stream control drives
  those.
- Page archives (section 2).

## 2. What newsroom has, and what we do with it

| newsroom feature | Zaal today | Plan |
|---|---|---|
| Link submission from chat (`!submit`), with dedup | Link previews and link holding in chat; no queue | **Port** (phase A) |
| Moderator triage: approve, reject, notes, trigger warnings, reorder, segments | Moderator console for chat only | **Port** (phase B) |
| Streamer deck with now playing | Producer desk (`desk.html`) | **Port** into the producer desk (phase B) |
| Now-playing OBS overlay, with a trigger-warning bar | Chat, alerts and goals overlays, paired by single-use code | **Port** (phase B) |
| `!video` reply and "post to chat" | Zaal bot sender exists in chat admission | **Port** (phase B) |
| Extraction per kind: article, YouTube, X, TikTok, Instagram, Reddit, Twitch | OpenGraph previews through a guarded fetch client | **Port**, in Go (phase B) |
| AI summary, credibility, topics, DMCA risk, content warning | No model in Zaal | **Port** (phase C), for channels an admin turns on |
| Related coverage (Brave Search) | None | **Port** with a free search source first (phase C) |
| Twitch stream markers when an item opens | Recordings carry wall-clock capture times; no chapters | **Adapt**: chapters on Zaal recordings (phase D) |
| Show notes (Markdown, JSON) and Discord webhook | None | **Port**, with recording links (phase D) |
| Questions (`!question`), with on-screen question | None | **Port** (phase E) |
| Raffles (`!enter`) | None | **Port** (phase E) |
| Shelves: saved, shareable link lists, send to deck | Clip lists only | **Port** (phase E) |
| Quick-add token, bookmarklet, browser extension | None | **Port** the token and bookmarklet (phase E); extension later |
| Moderator availability board | None | **Port** (phase E) |
| Suspicious-user log | Reports, audit log, bans, time-outs, screener holds | **Adapt**: a watch log built on Zaal signals (phase F) |
| Chatter flags, flag share links, private partner and group warnings | None | **Port** (phase F) |
| Raid log, raid tags and raid picker | Zaal has no raids | **Build** Zaal raids, then **port** the log and picker (phase G) |
| Stream control: commands, hype-train rules, media library | Own mix layers, presentation scenes and compositor; no hype trains | **Adapt**: commands and rules drive Zaal's mix; rules fire on Zaal events (phase H) |
| Page archives (frozen copies served from our domain) | None | **Defer**: republishing third-party pages under zaal.subcult.tv carries copyright risk. Link to the Wayback Machine instead |
| Themes | Zaal has its own theme picker | Nothing to port |

## 3. Design

All new server code lives in new controld packages with their own goose
migrations and `Routes(mux)`, like `control/report` and `control/vod`:
`control/deck` (phases A to E), `control/safety` (F), `control/raid` (G) and
`control/streamctl` (H). The web pages are React pages in `web/`, in the
existing shell. Nothing needs a new service or unit.

### 3.1 Who can do what

Zaal roles are platform-wide: `moderator` today means a moderator of every
channel (`control/auth/auth.go`; `caller.moderator()` in
`control/chat/proxy.go`). This plan adds two per-channel grants, both set by
the channel's streamer on the account page:

- **Channel moderators** (`channel_moderators(channel_id, user_id)`): chat
  moderation on that channel only, with the same powers platform moderators
  have there (time-outs, bans, holds, slow mode, clear chat). chatd checks the
  grant per room, so `caller.moderator()` becomes a check against the room's
  channel. A channel moderator can also triage that channel's deck. Platform
  moderators keep their powers on every channel.
- **Deck helpers** (`deck_helpers(channel_id, user_id, can_triage,
  can_set_now_playing, can_curate)`): deck work without chat moderation, for
  producers and researchers.

The channel's streamer and admins can do everything. Every grant and every use
of a channel-moderator power goes to the existing audit log.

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
  allowed, AI on or off (only when the admin has turned AI on for the
  channel), chapter on open.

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

**Availability.** AI is off for every channel until an admin turns it on for
that channel (`channel_ai(channel_id, enabled, monthly_budget, enabled_by,
enabled_at)`). The streamer can then switch it on or off in deck settings. A
channel without the admin grant never sends anything to a model provider.

**Providers.** controld speaks two wire formats, chosen in
`/etc/switch-tv/control/ai.env`:

| `AI_API` | Endpoint | Works with |
|---|---|---|
| `anthropic` | Anthropic Messages API (`POST /v1/messages`) | The Claude API |
| `openai` | OpenAI Chat Completions (`POST /v1/chat/completions`) | OpenAI, and anything that speaks the same format: Ollama, vLLM, llama.cpp server, OpenRouter |

The file also sets `AI_BASE_URL`, `AI_MODEL` and `AI_KEY_FILE` (root, 600; may
be empty for a local server). Both clients sit behind one Go interface,
`Enrich(ctx, Input) (Result, Usage, error)`, so the deck code does not know
which one runs. The default is `anthropic` with `claude-haiku-5-5`, the same
tier newsroom uses. Calls to the provider use a plain `http.Client` with a
fixed base URL, not the link-fetch client, so a local server on loopback or
the LAN works.

The answer must be one JSON object with the fields below. With `anthropic` we
ask for it through a single forced tool call; with `openai` through
`response_format` with a JSON schema, and servers that ignore that get the
schema in the prompt. Either way controld validates the object before storing
it. A test suite runs the same fixtures through both clients against recorded
responses.

**What is stored.** On approval, controld sends the extracted text (at most
5,500 characters) and stores:

- `summary`: 3 to 5 neutral sentences.
- `credibility`: one of mainstream, partisan-left, partisan-right, tabloid,
  trade, blog, social, unknown.
- `topics`: 3 to 6 short tags.
- `dmca_risk`: low, medium or high. The stored value is the higher of the
  model's answer and a fixed host list (studio, league and label sites high).
- `content_warning`: true only when the item likely shows graphic violence or
  death.

Unlike newsroom, the model never fetches the page itself. We fetch through our
guarded client and send the text, so one fetch path covers everything, any
provider works, and the model sees exactly what the moderators saw.

Failures (no key, refusal, unparseable answer) leave the AI fields empty and
keep the host-list DMCA value. The deck shows "No summary" and works without
them.

**Budgets.** Every call records its input and output tokens and its cost, from
a per-model price table in `ai.env`, in `ai_usage(channel_id, month, calls,
input_tokens, output_tokens, cost_micros)`. Two limits apply, and the first
one reached stops enrichment until the next month:

- a platform-wide monthly budget (`AI_MONTHLY_BUDGET` in `ai.env`), and
- the channel's own monthly budget, set by the admin when turning AI on.

The admin page shows spend per channel and in total. A local model with a
price of zero is limited only by call counts, which the same table records.

The DMCA rating is advice to the streamer, not a ruling. The deck says so.

### 3.6 Related coverage

Related coverage shows other outlets' reports on the same story under an
approved article. It starts on a free source and keeps the source behind an
interface (`Search(ctx, query) ([]Hit, error)`), so a paid API such as Brave
can be added later without touching the deck.

**Decision on 2026-12-18 (#632).** Use self-hosted SearXNG.
[GDELT's terms](https://gdeltproject.org/about.html) permit free reuse with
attribution and a link. The [DOC 2.0 introduction](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/)
describes article search. GDELT [describes historical ten-second spacing](https://blog.gdeltproject.org/using-web-ngrams-3-0-custom-media-catalogs-to-segment-by-country-state-ownership-partisanship-or-other-attributes/).
More recently, [DOC 2.0 HTTP 429 responses recorded on December 11](https://hyperresearch.ai/guides/gdelt-api)
asked callers to wait five seconds. That rules out our one-request-per-second
pace without a separate agreement.

With both AI switches on and a trusted [SearXNG endpoint](https://docs.searxng.org/dev/search_api.html)
configured, the producer can request related reports under an approved article.
Zaal sends words from the original headline to SearXNG, which can pass them to
its news providers. Results are cached per item for 24 hours. See the
[API and privacy details](../control/README.md#related-reports).

### 3.7 Chapters and show notes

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

### 3.8 Overlay

`deck-overlay.html` is an OBS browser source paired through the existing
single-use code flow (`/api/channel/events/{token,pair,source}`), not a token
in the URL. It shows the now-playing item, the trigger-warning bar, an
optional "up next" line and, in phase E, the on-screen question. Like the chat
overlay, it is plain DOM under the size budget in `make check-web`.

### 3.9 Phase E features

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

### 3.10 Watch log and chatter flags (phase F)

newsroom's suspicious-user log records chat from accounts Twitch marks as
low-trust or likely ban evaders. Zaal has no such feed, so the watch log
records chat from accounts that meet any of these Zaal conditions, each
switchable per channel:

- a moderator of the channel marked the account "watching";
- the account is less than 24 hours old;
- it is the account's first message in the channel;
- the screener or link holding held the message;
- the account has an open report on the channel.

The log (`safety_messages`) keeps the message text, the condition that matched,
and the moderator actions that followed (time-out, ban, unban, mark), and
lives in a new tab on `moderate.html`. Only the channel's streamer, its
channel moderators and platform moderators see it.

**Flags.** A channel moderator can flag a chatter with a category
(harassment, hate, spam, ban evasion, doxxing, other), up to 4,000 characters
of context, and logged messages as evidence (`chatter_flags`,
`chatter_flag_messages`). Flags expire after 90 days unless renewed, and the
author can withdraw one.

**Share links.** A moderator can share selected messages or one chatter's
record as a read-only link with a label, an expiry of at most 30 days, and
revocation (`safety_shares`, token stored hashed).

**Private warnings (#594, #703, #624).** Approved channel owners accept
direct invitations or join private groups for free. Flags start private. A
moderator picks the audience, writes a separate explanation and selects
evidence. Each share records both channels’ membership periods in the same
group. Leaving or rejoining ends access. Renewal adds no recipients.

The signed-in client's history request after joining or reconnecting
signals arrival. If the client skips history, the first posted or held
message after sharing fills a missing arrival. The recipient’s moderators can
see the viewer, source channel, category, dates, explanation and selected
messages. Private notes and the author stay with the source. Each recipient
records its own decision in `chatter_flag_reviews`. Only a manual chat ban
triggers enforcement. Recipients can report misuse and site admins can remove
a flag with a reason visible to the source.

### 3.11 Raids (phase G)

Zaal first needs raids of its own:

- A live streamer picks a live target channel and starts a raid with a
  10-second countdown that they can cancel.
- When it fires, controld publishes `raid.out` on the raider's event channel
  and `raid.in` on the target's. Watch pages on the raider's channel move to
  the target channel; the target's chat shows "Raid from <channel> with N
  viewers", and its alerts overlay can show it.
- A streamer can refuse raids, or accept them only from channels they follow.
- A raid counts viewers from the raider's current viewer count, so the target
  sees the same number the raider did.

Then the newsroom features come over unchanged in shape: a raid log
(`raid_channels` with in and out counts and last times, `raids` with direction,
viewers, category and title), tags and notes on channels, manual entries, and
a raid picker that lists live channels the streamer has raided or been raided
by, filterable by tag, with when they last met.

### 3.12 Stream control (phase H)

newsroom sends scene and source commands to Streamlabs through a relay, fires
rules at hype-train levels, and keeps a media library. Zaal drives its own mix
instead:

- **Commands**: switch presentation scene, show or hide a mix layer, play or
  remove a media item (`streamctl_commands`, with pending, done and failed
  status). They act on the existing mix state (`control/auth/mix.go`,
  `presentation.go`) and reach the compositor through the event bus, so no
  relay or desktop app is involved. The streamer and channel moderators can
  send them from the producer desk.
- **Rules**: a trigger and a command (`streamctl_rules`). Triggers are Zaal
  events: a raid in (with a viewer threshold), a follow, a goal level reached,
  a chat-activity level (messages per minute), a deck item set as now playing,
  and stream start. Each rule fires at most once per trigger instance
  (`streamctl_rule_firings`) and has an on or off switch.
- **Media library**: images and videos up to 50 MB per item, stored in the
  emote bucket under `media/<channel>/`, played as a compositor layer.
  Uploads are checked for type and size in controld, as avatar uploads are.

## 4. Delivery

One roadmap issue under the master roadmap (#271), one work issue per row, one
PR per work issue, each closing its issue. `make check-web` and the touched
e2e specs stay green.

| # | Work | Size | After |
|---|---|---|---|
| A0 | Per-channel chat moderators: table, account page, chatd checks per room | M | — |
| A1 | `control/deck` package, migrations, settings API, deck helpers | M | — |
| A2 | Deck commands in chatd, `DECK_INTAKE` stream, controld consumer, dedup | M | A1 |
| B1 | Extraction per kind through `preview.PublicClient()` | M | A1 |
| B2 | Triage tab on the moderator page | M | A0, A2, B1 |
| B3 | Deck panel in the producer desk, now playing, event types | M | B2 |
| B4 | Now-playing overlay | S | B3 |
| B5 | `!video` and "post to chat" from the Zaal bot | S | B3 |
| C1 | AI clients (Anthropic and OpenAI formats), admin grant per channel, enrichment on approve | M | B2 |
| C2 | Usage meter, platform and channel budgets, admin spend view | S | C1 |
| C3 | Related coverage through self-hosted SearXNG | S | C1 |
| D1 | Chapters on recordings, live and after | M | B3 |
| D2 | Show notes and Discord export | S | D1 |
| E1 | Questions and on-screen question | M | B4 |
| E2 | Raffles | S | A2 |
| E3 | Shelves | M | B3 |
| E4 | Quick-add token and bookmarklet | S | E3 |
| E5 | Moderator status | S | B3 |
| F1 | Watch log | M | A0 |
| F2 | Chatter flags and share links | M | F1 |
| F3 | Private partner and group warnings | M | F2, #703 |
| G1 | Zaal raids: start, countdown, viewer handoff, refusal settings | M | — |
| G2 | Raid log, tags and picker | S | G1 |
| H1 | Stream-control commands on the mix | M | — |
| H2 | Stream-control rules on Zaal events | M | H1, G1 |
| H3 | Media library | M | H1 |

Phases A and B give a usable deck without any paid service. C and D can run in
parallel after B. E items are independent of each other. F needs A0; G and H
need nothing from the deck and can start at any time.

### Deploying

Every phase changes controld, and phases A, B (`!video`), F and G change
chatd, so each needs `deploy/tv/install.sh`, which restarts every app unit and
cuts live streams. Install only when `/api/directory` lists no live channel,
run `switch-tv-backup` first, and record the release in the operator's briefing for the production server as
earlier releases were. Changes to `web/dist` alone can be swapped in while a
channel is live.

## 5. Data and privacy

What these features keep about viewers: the submitter's user ID and display
name, the text of the message that carried the link, question text, raffle
entries, watch-log messages, and flags with their evidence.

- Rejected items and their messages are deleted after 7 days; closed raffles'
  entries after 30 days; watch-log messages not attached to a flag after
  30 days; expired or withdrawn flags and their evidence 30 days after they
  end. A daily pass in controld's existing hourly loop does this.
- When a viewer deletes their account, their submissions, questions and
  entries keep only "deleted user". Flags about them and their watch-log
  messages are deleted.
- When a streamer deletes their account, their deck, shelves, notes, settings,
  raid log, rules and media go with it (`ON DELETE CASCADE`). Their flags and
  shares go too.
- With AI on, link text goes to the configured model provider. With related
  coverage on, requested headlines go to SearXNG and its news providers.
  The viewer guide's privacy section and
  the site docs say so before the feature ships, and both are off by default.
- The owner reviews the viewer guide and account terms for private warnings
  before F3 ships.

## 6. Reuse and licence

newsroom is MIT-licensed (copyright 2026 The Broadside). Most of this plan
reimplements its behaviour in Go and React, which needs no notice. Where we
carry over text or data closely (the enrichment prompt, the DMCA host list,
the link rule, kind detection, flag categories), we add newsroom's copyright
and licence to a `THIRD_PARTY_NOTICES.md` in the same PR.

## 7. Decisions

Recorded 2026-12-17:

1. Port the features into controld and the Zaal web app; do not run newsroom
   alongside Zaal (section 1).
2. Chat intake goes through a JetStream stream, not the sampled chat fan-out
   (3.2).
3. The model reads text we fetched; it never fetches pages itself (3.5).
4. Scope: everything in section 2 except page archives, which are deferred.
   The suspicious-user log, chatter flags, private warnings, raids and stream
   control are in, adapted to Zaal signals where newsroom used Twitch's.
5. Model access supports both the Anthropic Messages API and the OpenAI Chat
   Completions format, chosen per deployment (3.5).
6. Budgets: a platform-wide monthly budget and a per-channel monthly budget;
   the first one reached stops enrichment (3.5).
7. AI is available only to channels an admin turns on (3.5).
8. Related coverage uses self-hosted SearXNG behind an interface that
   can take a paid API later (3.6).
9. Zaal gains per-channel chat moderators (3.1, A0).

Open, to settle when the phase starts:

1. Which model to start with in production. The plan defaults to
   `claude-haiku-5-5` through the Anthropic API.
2. The starting platform-wide monthly budget.

## 8. Sources

- newsroom at `778ae5e`: `README.md`, `lib/enrich.ts`, `lib/submit-url.ts`,
  `lib/url.ts`, `lib/safe-fetch.ts`, `lib/discord.ts`, `lib/raffle.ts`,
  `lib/chatter-flags.ts`, `app/api/twitch/eventsub/route.ts`,
  `app/privacy/page.tsx`, and in `supabase/migrations/` the suspicious log,
  suspicious shares, chatter flags, flag network, raids, raid tags and stream
  control files.
- Zaal: [architecture-plan.md](architecture-plan.md),
  [control/README.md](../control/README.md),
  [deploy/chat/README.md](../deploy/chat/README.md),
  `control/chat/{commands,review,batch,proxy}.go`,
  `control/preview/preview.go`, `control/internal/events`,
  `control/auth/{mix,presentation}.go`.
