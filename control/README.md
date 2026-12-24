# Control plane

The Go module for the control plane and the chat service. The chat service is
described in [deploy/chat](../deploy/chat/README.md). This file covers
`controld`: accounts and stream keys (the `auth` package) and the directory of
live channels (the `directory` package). The ingest gateway's key
check, `ingestd` and the `ingest` package, is described in
[services/ingest](../services/ingest/README.md#stream-keys).

## Run locally

```sh
make control   # Postgres on 127.0.0.1:4483, controld on 127.0.0.1:4484 and 4485
make dev       # in another terminal; the web app proxies /api to controld
```

Open <http://localhost:5180/account>. Use `localhost`, not `127.0.0.1`:
browsers refuse passkeys on an IP address. Emails are written as JSON files to
`.tools/control/mail-4484/`; open the link from the newest one. The Postgres data
stays in `.tools/control/db-4483/` between runs. `deploy/control/dev.sh` lists the
port and directory variables.

To make the first admin, sign up and confirm the address, then run:

```sh
cd control && DATABASE_URL=postgres://postgres:postgres@127.0.0.1:4483/postgres go run ./cmd/controld set-role you@example.com admin
```

Use `streamer` instead of `admin` to try stream keys with `make ingest`. Live
channels are listed on <http://localhost:5180/browse?tab=live>.

## Accounts

- **Sign-up** takes an email address, a display name (3 to 25 letters, digits or
  underscores, unique, shown in chat later) and a password of 12 to 128
  characters. The answer is the same whether or not the address already has an
  account; the owner of a used address gets an email saying so.
- **Email verification**: sign-up sends a link that works once and expires after
  24 hours. Following it confirms the address and signs the user in. Password
  sign-in is refused until the address is confirmed, and resends the link.
  A signed-in account whose address is not confirmed, which no sign-in allows
  today, is offered a new link on the account page (`POST /api/me/email/verify`,
  202, or 409 when the address is already confirmed), as a channel's
  [confirmed-email rule](../deploy/chat/README.md#confirmed-email) can ask for one.
- **Passwords** are hashed with argon2id (RFC 9106's second recommended option:
  64 MiB, 3 passes, 4 lanes; at most 4 hashes run at once). A sign-in for an
  unknown address is checked against a dummy hash, so it takes as long as a wrong
  password.
- **Password reset** sends a link that works once and expires after an hour.
  Setting a new password ends every other session of the account.
- **Passkeys** (WebAuthn, through `github.com/go-webauthn/webauthn`) are added by
  a signed-in user and are discoverable, so signing in with one needs no email
  address. Users can list and remove their passkeys. The relying party ID is the
  host name of `PUBLIC_URL`.
- **Two-factor** (authenticator app, RFC 6238 TOTP: SHA-1, 6 digits, 30-second
  steps) is turned on from the Security section of the account page: the current password makes a new
  secret, shown as a QR code and an `otpauth://` URI, and a code from the app
  confirms it. Turning it on ends every other session and shows 10 single-use
  backup codes once. After that a correct password (or a password reset link)
  gets a challenge, not a session: `POST /api/auth/sign-in/two-factor` with a code
  from the app or a backup code finishes the sign-in. Passkey sign-in skips the
  code. A password reset does not turn two-factor off.
  - The secret is sealed with AES-256-GCM under `TWO_FACTOR_KEY`, bound to the
    user ID; without the key two-factor cannot be turned on, and accounts that
    have it can sign in only with a backup code. Backup codes have 80 random
    bits and only their SHA-256 is stored; a used one is deleted.
  - A code is accepted one step either side of now, and each step only once
    (`last_step`), so an overheard code cannot be replayed.
  - A challenge lasts 5 minutes, works once and takes 3 wrong codes. Codes are
    also limited per account: 5, then one every 2 minutes, across sign-in and
    the account page.
  - Turning it off needs the password and a code; new backup codes need a code.
    Someone who lost both the app and the codes is helped by an operator, after
    checking who is asking: `controld disable-two-factor EMAIL`.
  - Codes and secrets are never logged; turning two-factor on or off is logged
    with the user ID.
- **Links** put their token in the URL fragment (`/account#verify=…`), which
  browsers do not send to servers, so the token stays out of proxy logs.
- **The sign-in dialog** (`web/src/components/AuthDialog.tsx`, rules in
  `web/src/auth-dialog.ts`) is on every page with the top bar. A plain click on Log in
  or Sign up there, or on Follow while signed out, opens it over the page instead of
  going to `/account`. It is a modal `<dialog>`: the page behind is inert, Tab
  stays inside, Escape closes it and the focus goes back to what opened it. Its tabs,
  Log in and Sign up, switch between the account page's own forms, and Log in holds
  the passkey, the two-factor code and the reset-link request. Both links stay links
  to `/account`, so a middle click or Ctrl-click opens the page. A Follow opens
  it on Sign up with a line on what following gives. After a sign-in the dialog sends
  the `zaal-session-changed` event: the account menu, the follow store (so the follow
  buttons, the sidebar and the bell) and the chat room ask again, and a Follow that
  opened the dialog is carried out, with no reload. Sign-up waits for the emailed link,
  so the dialog says so, and the follow is kept for the page the link leads back to.
  Closing the dialog without signing in drops the follow. Password resets, email
  changes and the emailed links stay on `/account`, and so do the prompts that
  link to it, such as "Sign in or sign up to chat".
- **Account menu** shows your avatar or initial and your name. Start streaming
  opens the stream key settings in the Channel section of the producer desk for
  streamers and admins. Other viewers see how to request the streamer role.
- **Account page tabs** are the fragment too: `/account#profile`, `#security` and
  `#preferences`, the same for every account. With no fragment, or an unknown one, the
  page opens Profile. Signed out it shows the sign-in forms and Preferences, with no
  tabs.
- **Producer desk** (`/desk`) is the one dashboard for running a channel. Its sidebar
  groups the sections as Stream, Audience, Content, Moderation, Settings and Output;
  `web/src/sections.ts` lists them, and a new dashboard page is one entry there and
  one panel in `ProducerDesk.tsx`. The channel's settings (`#channel`, `#chat`,
  `#points`, `#deck`) moved there from the account page, and a streamer's old
  `/account#channel` link opens `/desk#channel`. The moderation console keeps its own
  route, `/moderate`, linked from the Moderation group, beside the desk's own
  [Review and appeals](../deploy/chat/README.md#moderator-console) section, and Stage keeps
  its own page, `/stage.html`, linked from the Stream group. Helpers use
  `/desk?channel=<name>`, which shows only what they may run, with no sidebar.
  Who can chat, what is filtered and how the channel is protected are set in one place,
  [Moderation settings](../deploy/chat/README.md#moderation-settings) (`/desk#mod-settings`).
  The desk's header has a search (Ctrl+/, Cmd+/ on a Mac) over its sections and
  settings. It asks no server: `web/src/desk-search.ts` lists each setting with its
  other words, so a new setting goes there too. Choosing a setting such as slow mode
  opens its Moderation settings card and focuses it.
- **Quick actions** sit at the top of the desk's Live controls. The streamer picks them
  from a catalogue and orders them: add a marker (with or without a description), clip
  the last 30 seconds, edit stream details, raid, start a poll, clear chat, and turn
  emote-only, followers-only, slow or raid mode on and off. Each uses the same API or
  chat call as its own section. The toggles show the channel's current modes. Slow mode
  turns on at 30 seconds and followers-only for any follower; chat settings offer other
  lengths. The set is not part of the desk layouts below: it is saved in the browser's
  local storage under the channel's name (`web/src/quick-actions.ts`).
- **Desk layouts** arrange the panels of Live controls: quick actions, stream details,
  markers, mix commands, Stage mix, local OBS and activity. The Layout menu opens a
  saved layout or a preset: Standard (every panel, and the default), Essentials,
  Moderation or Wide. Edit layout adds, removes and reorders panels and sets each one's
  width in quarters of the desk, with the arrow keys on its width handle or by dragging
  it; the layout's name is edited there too, and nothing is kept until Save. Editing a
  preset saves a new layout; New layout starts one from what is open. A saved layout can
  be reset to the preset it started from, or deleted. Phones show every panel full
  width. Layouts are stored per account (`control/layout`, table `desk_layouts`), so
  they load on any device; the server checks their shape and limits (20 layouts, 40
  panels each, names up to 40 characters) but not the panel names, and the desk drops
  names it no longer has. Another section's panel joins Live controls by adding itself
  to the catalogue in `web/src/desk-layout.ts`.

## Viewer registration

The account page and sign-in dialog read the public status. The server checks
the pause file again on every registration before inserting a user or sending
mail. Pausing leaves existing verification links, login, recovery and active
sessions available. New accounts get the viewer role. Streaming requires a
separate grant.

With Brevo, registration attempts that pass validation and unverified login
resends share a budget of 20 requests, replenished by one every 15 minutes.
It resets on process restart. A name conflict can still consume an attempt.
Password resets bypass this budget. The per-address and per-IP limits still
apply. A 429 includes `Retry-After`. See the [operator guide](../deploy/tv/README.md#viewer-signups).

## Sessions and request safety

- A session is a random 256-bit token in the cookie `__Host-session`: `Secure`,
  `HttpOnly`, `SameSite=Lax`, `Path=/`. Postgres stores only its SHA-256.
- Sessions last 14 days (`SESSION_TTL`) from sign-in and are not extended. Signing
  out deletes the session on the server. Expired sessions, links, and passkey and
  two-factor challenges are pruned hourly.
- Cross-site request forgery: Go's `http.CrossOriginProtection` refuses requests
  that change state when `Sec-Fetch-Site` or `Origin` shows another origin, and
  request bodies must be `application/json`, which HTML forms cannot send. The
  web app must therefore reach `/api` on its own origin, through the Vite proxy
  locally and a reverse proxy in production.
- Rate limits, kept in memory per instance: 30 requests at once and then one
  every 2 seconds per client address on the endpoints that need no session;
  5 password sign-ins and then one every 3 minutes per email address; 3 emails
  and then one every 10 minutes per address. A refused request gets 429 with
  `Retry-After`.
- Passwords, tokens and email addresses are not logged. Unexpected errors are
  logged without request bodies, and role changes are logged with user IDs.

## Site admin access checks

Only site admins can use [account review](reputation/README.md), address
diagnostics, ban evasion review and temporary IP bans. A channel moderator
cannot review a ban evasion case even when it comes from their own channel.

Run the access checks from the repository root.

```sh
scripts/install-chat.sh
cd control
go test -count=1 -run '^(TestReview|TestAddressProxy|TestTemporaryIPBans)$' ./auth ./reputation ./evasion
```

The tests use disposable services. They confirm that a channel grant works
before checking that the admin endpoints refuse the same account. They also
check streamer and platform moderator sessions. Production features can stay off.

## Private address matching

Collection is off by default. Get owner approval for the collection point,
retention and [viewer notice](../site/viewer-guide/index.html) before enabling it.
The [proxy requirements](../deploy/tv/README.md#client-address-verification)
apply even with `TRUST_PROXY=true`. A missing or invalid setting disables
verification without changing rate limits or sign-in.

A current site admin can request `GET /api/admin/address-status`. The uncached
reply contains only two booleans. `reliable` means this HTTP request passed the
proxy checks. `recording_enabled` reports the opt-in configuration, even if this
particular request failed verification. The diagnostic never records an
observation or tests storage. Anonymous requests get 401 and other roles get 403.

The sole collection point is successful token signing for a signed-in
`GET /api/chat/token`, including automatic renewals. A token request proves
neither a message nor activity in any particular channel. Storage failure or an
unverified request leaves chat available. The private, unlogged Postgres table
`address_observations` keeps one row per user, replacing the previous observation.
It holds the account ID, database timestamp and HMAC-SHA-256 of the exact
address bytes after unmapping IPv4. No address, tag or proxy credential belongs
in chat tokens, events, shared evidence, logs, exports or database dumps.
Keep parameter and request-header logging off. A database crash can clear rows.

`internal/address.Verifier.Matches` compares the current verified HTTP request
with one specified account under the active key. Treat a false result or an
error as no evidence. A shared address alone cannot identify an individual.
Matches expire 24 hours after issuance. Startup and hourly cleanup remove
expired rows even with recording off. Deleting the account cascades immediately.
Exclude the rows from manual dumps just as [backup.sh](../deploy/tv/backup.sh)
does. For immediate erasure, stop recording on all instances and have the
database owner clear `address_observations` before resuming.

To rotate, disable recording everywhere, replace `ADDRESS_MATCH_KEY` on all
instances, then restart them together before resuming. Retire the old key.
There is no fallback to earlier keys. Old tags age out normally. To rotate
`ADDRESS_PROXY_TOKEN`, replace it on the verified front and controld together.
Mismatches disable observations.

## Private ban review

Leave `EVASION_REVIEW` off until the owner reviews the viewer notice, retention,
thresholds and false positives. Only `true` enables it. It requires a configured
chat broker and [address recording](#private-address-matching). Disabling
recording or restarting controld clears the live queue. Follow the coordinated
rotation procedure above. Each instance ignores both accounts' observations
from before its startup, including pairs that still match under an old key.

The moderation console requests `GET /api/admin/evasion` every 30 seconds.
Only current site admins can read or decide cases. Each read and decision
rebuilds the queue from these conditions, in order.

1. Exactly two accounts have the same latest verified token request address
   among the last 24 hours of observations. More accounts suppress the match.
   The original account's observation must precede a current channel ban and
   be less than 30 minutes old.
2. Someone created the second account within ten minutes after the ban.
   Its current name repeats the entire original name (at least eight
   characters, ignoring case) followed by one to four digits.
3. The new account posted under that name in the same room after signup.
   The message must remain in its last 50 published chat messages.
   A verified token request in the five minutes after the post must match
   the original observation. A cached observation cannot qualify a later
   post. Requests can come from another session. Neither request identifies
   the connection that sent a message.

Reviews expire 30 minutes after the first observation or sooner when any
condition fails. Deleted messages, unbans, successful appeals and replacement
bans invalidate the old evidence. Timeouts never qualify. This deliberately
misses other names, existing accounts, short sessions without a subsequent
request and accounts that change networks. Two people in a household, school
or VPN may still match. Check the room and account history before deciding.

`POST /api/admin/evasion` accepts the opaque case `id` and a `decision` of
`dismiss` or `confirm`. A changed or closed case returns 409. Both choices
close the pair for this room and ban revision. Neither sends a notification,
changes access or reputation, or publishes evidence. The private
`evasion_decisions` table records the room, revision, two account IDs,
reviewer ID, decision and time. Exclude it from dumps. Startup and hourly
cleanup remove decisions after 24 hours even when review is off. Deleting
either account removes the decision and deleting a reviewer clears their ID.

## Temporary IP bans

Off by default. Owner review of scope, duration, recovery and the
[ingress contract](../deploy/tv/README.md#temporary-ban-ingress) is required
before activation. This feature does not require chat observation collection.

In Account → Security, a current site admin enters one exact public IPv4 or IPv6
address, selects a reason and enters 5–1440 whole minutes. Use a trusted incident
source. Never paste an address into a ticket or chat. The server applies the
front's infrastructure exclusions and treats mapped IPv4 as IPv4. It refuses
ranges, self-blocks, expired previews and duplicate active bans. The preview
warns about shared networks and shows the scope. Only its author can confirm
it, once, within two minutes. The timer starts on confirmation.

* Block registration, email verification, password sign-in, both passkey sign-in
  steps, second-factor sign-in, password-reset confirmation (which signs in),
  display name changes and every human `chat:send`, including commands.
* Keep viewing, account help, reset requests, sign-out, chat tokens, reading,
  moderation, channel appeals and other actions available. Existing sessions
  stay signed in. A person who cannot sign in can appeal through
  [SUBCULT support](https://subcult.tv/contact). Review the time and ban ID
  privately. A household, carrier or school can share an address and a person
  can switch networks. An address alone cannot establish who acted.
* Refresh the private list to see ban IDs, reasons, durations and expiry times.
  Lift by ID. An IP lift never undoes a channel ban. Every covered action queries
  Postgres with database time. No process caches decisions. With enforcement
  enabled, a failed check returns 503 and a match returns 403.

The uncached admin API uses `GET /api/admin/ip-bans` and JSON POSTs below
it. `/preview` takes `address`, `minutes` and `reason` (Repeated spam,
Repeated harassment or Repeated ban evasion). `/confirm` and `/revoke` each
take only `id`. The address stays in the admin's local form and the preview
request body. The response contains no address or match code.

The private `ip_bans` table has independent Goose history in `ipban_db_version`.
It stores an HMAC of the canonical address under a separate key and a lifecycle
record with the acting admin ID, fixed reason, duration, confirmation and expiry
times and any revocation time and actor. Revocation clears the HMAC immediately.
Startup and hourly cleanup remove stale previews, record elapsed bans at their
scheduled expiry and clear their HMACs, even with enforcement off. The audit
record expires 30 days after the end. Restrict database and WAL access. Exclude
these rows from dumps. Restoring a nightly dump loses bans and their audit.

### Lockout recovery

An admin with an existing session can still lift a ban, even from the blocked
network. Otherwise use another verified network or ask another site admin.
For operator recovery on the control host, use the service database environment
and find the active ID without selecting private match material.

```sql
SELECT id, reason, created_at, expires_at FROM ip_bans
WHERE expires_at > now() AND revoked_at IS NULL ORDER BY created_at DESC;
```

Run `controld lift-ip-ban ID` with that UUID. This records `operator` as
revoker and needs no browser session. Check that the row now has a revocation
time and sign-in works again. If verification itself is broken, disable
`IP_BANS` on every controld and chatd together, restore the prior socket route
and reconnect clients. Unexpired bans resume on reactivation with the same key.

## Roles

Each user has one role: `viewer` (the default), `streamer`, `moderator` or
`admin`. The role is read on every request, so a change applies at once.
A streamer's per-channel grants are apart from these: chat moderators
(`channel_moderators`) and [VIPs](../deploy/chat/README.md#vips) (`channel_vips`),
who skip some chat limits and moderate nothing. Chatd reads both from the
internal `POST /internal/moderators`.

| Endpoints | Allowed |
|---|---|
| `/api/me`, `/api/chat/token`, `/api/passkeys…`, `POST /api/clips`, `PATCH /api/clips/{id}` | any signed-in user |
| `DELETE /api/clips/{id}` | the clip's creator, the streamer of its channel; see [Clips](#clips) |
| `GET /api/follows`, `GET /api/following/videos`, `PUT` and `DELETE /api/channels/{channel}/follow` | any signed-in user; see [Follows](#follows) |
| `/api/stream-key`, `/api/channel/publish`, `/api/stage/room`, `/api/stage/invites` | streamer, admin |
| `POST` and `DELETE /api/channels/{channel}/emotes…` | the channel's streamer, any admin; see [Emotes](#emotes) |
| `PUT /api/channels/{channel}/info` | the channel's streamer, any admin; see [Channel info](#channel-info) |
| `PUT` and `DELETE /api/channels/{channel}/avatar` | the channel's streamer, any admin; see [Channel avatar](#channel-avatar) |
| `POST /api/reports` | any signed-in user; see [Reports](#reports) |
| `GET /api/preview` | any signed-in user; see [Link previews](#link-previews) |
| `GET /api/reports` | moderator, admin |
| `/api/moderation/…` | moderator, admin |
| `/api/admin/…` | admin |

No session gets 401; the wrong role gets 403. Admins cannot change their own
role, so at least one admin remains.

## Chat

`GET /api/chat/token` gives the signed-in user a token that connects them to the
chat gateways, with their account ID, name and current role. It lasts 5 minutes.
See [deploy/chat](../deploy/chat/README.md#identity).

`GET /api/chat/gateways?channel=chat:<name>` lists the
[chat gateways on other servers](../deploy/chat/README.md#gateways-on-other-servers) a page
should try, in order, before the one at home. A signed-in viewer also gets a token that those
gateways take, for that channel only. The list is empty without `CHAT_GATEWAYS_CONFIG`, for
whoever moderates the channel, and while IP bans are on. The file is
`{"gateways": [{"id": "chat-1", "url": "wss://chat-1.example.com/connection/websocket", "weight": 1}]}`,
which `deploy/chat/remote.sh use` writes. controld asks each gateway every 5 seconds and lists
those that answer; `switchtv_chat_gateway_healthy` at `/metrics`, by `gateway`, says which.

## API

All bodies are JSON. Errors are `{"error": "…"}`.

| Method and path | Body | Result |
|---|---|---|
| `GET /api/auth/sign-up/status` | none | 200 with `{"open":true}` or `{"open":false}`, uncached |
| `POST /api/auth/sign-up` | `email`, `name`, `password`, `birth_date` (YYYY-MM-DD) | 202 for accepted requests, 400 under 13, 429 when limited, 503 when paused |
| `POST /api/auth/verify-email` | `token` | 200 user, signed in |
| `POST /api/auth/sign-in` | `email`, `password` | 200 user, signed in; 202 `two_factor_required`, `challenge` when two-factor is on; 401; 403 if unconfirmed |
| `POST /api/auth/sign-in/two-factor` | `challenge`, `code` (app or backup code) | 200 user, signed in; 401 wrong code; 400 expired or used challenge; 429 |
| `POST /api/auth/sign-out` | | 204 |
| `POST /api/auth/password-reset` | `email` | 202; sends a link if the account exists |
| `POST /api/auth/password-reset/confirm` | `token`, `password` | 200 user, signed in; 202 challenge as sign-in when two-factor is on |
| `POST /api/auth/passkey/begin` | | `challenge_id`, `options` for `navigator.credentials.get` |
| `POST /api/auth/passkey/finish` | `challenge_id`, `credential` | 200 user, signed in |
| `GET /api/me` | | the signed-in user |
| `PUT /api/me/birth-date` | `birth_date` | 200 user; 400 under 13; 409 if already set. The date is never returned, only `needs_birth_date` |
| `GET /api/me/two-factor` | | `available` (the server has `TWO_FACTOR_KEY`), `enabled`, `backup_codes_left` |
| `POST /api/me/two-factor/setup` | `password` | 200 `secret` (base32), `uri`, `qr` (PNG data URL); 409 if on; 503 without `TWO_FACTOR_KEY` |
| `POST /api/me/two-factor/confirm` | `code` | 200 `backup_codes`; two-factor is on and other sessions end |
| `POST /api/me/two-factor/backup-codes` | `code` | 200 `backup_codes`, replacing the old ones |
| `POST /api/me/two-factor/disable` | `password`, `code` | 204 |
| `GET /api/chat/token` | | `token`, `name`, `expires_at`; 503 without `CHAT_TOKEN_SECRET` |
| `GET /api/chat/gateways?channel=chat:<name>` | | `gateways`, `token` for a signed-in viewer; 503 if the database does not answer |
| `GET /api/passkeys` | | `passkeys` |
| `POST /api/passkeys/register/begin` | | `challenge_id`, `options` for `navigator.credentials.create` |
| `POST /api/passkeys/register/finish` | `challenge_id`, `credential`, `name` | 201 passkey |
| `DELETE /api/passkeys/{id}` | | 204 |
| `GET /api/moderation/users/{name}` | | ID, name, role and creation time; no email |
| `GET /api/admin/users?offset=N` | | `users`, 100 at a time |
| `PUT /api/admin/users/{id}/role` | `role` | 200 user |
| `GET /api/stream-key` | | `broadcast`, `created_at` or null if there is no key, and `ingest` (below) |
| `POST /api/stream-key` | | 201 `broadcast`, `created_at`, `key` and `ingest`; replaces any old key |
| `POST /api/channel/publish` | `session`, `take_over` | 200 `broadcast`, `session`, `relay_url`, `token`, `expires_in` (seconds), `server_time`; 409 with `live` when the channel is live already; 410 when the session has ended; see [Going live from the browser](#going-live-from-the-browser) |
| `DELETE /api/channel/publish` | `session` | 204; the session gets no more tokens |
| `POST /api/stage/room` | | 200 `room`, `url`, `token`, `identity`, `expires_at`: the streamer joins their own room; see [Stage](#stage) |
| `POST /api/stage/invites` | `expires_in` (seconds, optional) | 201 `room`, `invite_url`, `expires_at` |
| `DELETE /api/stage/invites` | | 204; every invite link of the streamer stops working |
| `POST /api/stage/join` | `invite`, `name` | 200 as `/api/stage/room`, as a guest; 403 for an unknown, revoked or expired invite; needs no session |
| `GET /api/stage/front-row?broadcast=NAME` | | `live`, `seats`, `free`: whether the stream's room is live and how many seats are free; see [Front row](#front-row) |
| `POST /api/stage/front-row` | `broadcast` | 201 as `/api/stage/room` plus `seat` and `renew_in` (seconds); 404 when the room is not live, 409 when the front row is full or the address already holds 2 of its seats; needs no session |
| `POST /api/stage/front-row/{seat}` | | 204, renews the seat; 404 when it has lapsed |
| `DELETE /api/stage/front-row/{seat}` | | 204, gives the seat back |
| `GET /api/desk/layouts` | | the signed-in person's `active` (a layout's `id` or `preset:<id>`) and `layouts` (`id`, `name`, `base` preset, `panels` of `id` and `width` 1–4); empty when nothing is saved |
| `PUT /api/desk/layouts` | the same document | 204, replacing what was saved; 400 for a document out of shape or over the limits |
| `GET /api/session?broadcast=NAME[&relay=ID][&slow=1][&failed=ID]…[&cdn=ID][&failed_cdn=ID]…[&hls_only=1]` | | `broadcast`, `relay_url`, `token`, `expires_at`, `expires_in` (seconds), `hls_url` if configured, `hls_expires_in` (seconds) if that is signed, `relay` with [several relays](#several-relays), `cdn` with [several CDNs](#several-cdns), and `moq_retry_in` (seconds) while [every relay is full](#a-full-relay); see [Relay sessions](#relay-sessions) |

`credential` is the browser's `PublicKeyCredential.toJSON()`. A user is `id`,
`email`, `name`, `role`, `email_verified` and `created_at`.

## Stream keys

- A stream key is a random 256-bit token, shown once in the reply that makes it.
  Postgres stores only its SHA-256, in `stream_keys`, one row per user.
- A key publishes one broadcast: `<name>.hang`, the owner's display name in
  lower case.
- Making a new key replaces the row in one statement, so the old key fails its
  next check. The key check also reads the role, so a streamer who loses the
  role loses the key at once.
- Keys are not logged; making one is logged with the user ID.
- `ingest` holds the server addresses of the caller's own slot on the ingest gateway, `srt`
  (`srt://host:port`) and, if the slot takes RTMP, `rtmp` (`rtmp://host:port/live`). Neither
  holds a key: the streamer adds it as the SRT `streamid` or the RTMP stream key. It is null when
  `INGEST_HOST` is not set or the streamer has no slot in `INGEST_STREAMS`. Nobody sees another
  streamer's slot.

The ingest gateway checks keys, the Stage mixer gets its join tokens, and the
chat service asks who follows a channel and which emotes it has, through the internal API, which `controld` serves on `INTERNAL_ADDR`. It has no
authentication of its own: bind it where only those services can reach it, and
never route it through the public proxy.

| Method and path | Body | Result |
|---|---|---|
| `POST /internal/ingest/authorize` | `key` | 200 `user_id`, `name`, `broadcast`; 403 for a missing, unknown or replaced key, or a user who is no longer a streamer or admin |
| `POST /internal/stage/compositor` | `room` | 200 `room`, `url`, `token`, `identity`, `expires_at`: a `compositor` token for that room; 400 for a room name that is not a lower-case display name; 503 without LiveKit |
| `POST /internal/delivery` | `published`: broadcasts on offer, by relay ID | 200 `broadcasts`, the live streams that may be published to [other vendors](#another-vendors-relay); 502 if they cannot be listed. Only there when `DELIVERY_CONFIG` has such a relay |
| `GET /internal/emotes/{channel}` | | 200 `emotes`, as `GET /api/channels/{channel}/emotes` lists them; 404 for no such channel |
| `GET /internal/follows/{channel}/{user ID}` | | 200 `followed_at`, when the user followed the channel, where `{channel}` is the lowercase channel name; 404 if the user does not follow it or either identifier is invalid |
| `GET /healthz` | | 200 |

## Going live from the browser

The producer desk can publish a camera and microphone straight to the relay
([web/src/golive](../web/src/golive/README.md)). The stream key and the ingest gateway take no
part in it. `POST /api/channel/publish` gives the page a relay token (`control/golive`):

- It is for a signed-in streamer or admin whose channel has a slot in `INGEST_STREAMS`. The
  recorder, the transcoder and the packager serve only the streams in that list, so a stream
  without a slot would reach MoQ viewers alone.
- The token may publish `<name>.hang` and the paths beneath it. It cannot watch anything, and it
  cannot publish another channel.
- It lasts `RELAY_TOKEN_TTL`. The page renews it after three quarters of that time by sending
  the `session` from the first reply. Signing out, losing the role or the slot, and Stop each end
  the renewals, and then the relay closes the connection when the last token runs out: after 5
  minutes at most, with the default.
- A channel has one session. A new one replaces it, so a stream from another browser stops
  getting tokens. If the new one ends before its first renewal, for example because its page could
  not reach the relay, the earlier session goes on. The current session is in memory only: after a
  restart of controld, the first session that renews is the channel's.
- A request without a session asks the relay whether the channel is live. If it is, from streaming
  software or another browser, the reply is 409, and the page asks the streamer before it sends
  `take_over`. The relay serves the newest of two streams with one name. The older one comes
  back when the newer one ends.
- `server_time` lets the page correct a wrong clock, because the stream's timestamps come from
  the streamer's computer.
- An account may ask 15 times at once, and then once every 2 s.

Tokens are not logged. The log has the user ID when a stream starts and stops.
`switchtv_publish_token_requests_total` at `/metrics` counts the requests by `result`:
`started`, `renewed`, `stopped`, `live` (409), `ended` (410), `no_slot`, `role`, `signed_out`,
`limited`, `bad_request` or `error`.

The relay closes a connection when its token expires. moq-lite 07 takes a new token on the open
connection, and [the relay's configuration](../deploy/relay/relay.toml) turns that version on.
On an older version the page connects again with the new token, and viewers miss up to half a
second.

## Directory and viewer counts

`/browse` is Browse. It opens on a Categories tab: a tile for each category with a live
channel, most watched first, with its viewers and live channels. The Live channels tab
(`/browse?tab=live`) lists the channels that are live, with approximate viewer counts, and
asks again every 2 s. It sorts by viewers, high to low (the default, left out of the address),
by viewers, low to high (`?sort=viewers-low`), or by when the stream started (`?sort=recent`); an
unknown sort is the default. Its filters are a language, a tag and mature streams (`?lang=`,
`?tag=`, `?mature=`). The language list shows names in the reader's browser languages
(`en` reads "English"), and the address keeps the code. Clear filters appears once a filter is
set; it clears all three and keeps the sort. The Categories tab adds up the same list in the browser, asking every 10 s, so it leaves out
mature streams a viewer chose to hide; it does not call `GET /api/categories`. A link from before the
tabs, with `sort`, `lang`, `tag` or `mature` and no `tab`, opens Live channels. Neither endpoint
needs a session.

A category's page is `/category?name=<slug>&tab=<tab>`, where the slug is the one
`GET /api/categories` gives (`just-chatting` for "Just Chatting") and the tab is `live` (the
default, left out of the address; it takes the same `&sort=` and filters as Browse), `videos` (past broadcasts from
`GET /api/vods?category=`) or `clips` (a placeholder until clips are listed by category).

A channel's page is `/@<channel>?tab=<tab>`, where the channel is the
broadcast name without `.hang` (`alice` for `alice.hang`) and the tab is `home` (the
default, left out of the address), `videos`, `clips` or `about`. Channel names in the
directory and on the watch page link to it. It uses `/api/directory`, `/api/vods` and
`/api/clips`; follower counts are not served yet, so it shows a dash. The videos tab sorts `&sort=popular`;
the clips tab sorts `&sort=top` and takes `&window=24h`, `7d` or `30d` (recent and all time are the defaults, left out).
The page shows the streamer's [banner and accent colour](#banner-and-accent-colour) when set.
The home tab starts with their [featured item and ends with their suggested
channels](#featured-item-and-suggested-channels).
The home tab shows the offline banner, the four newest recordings, a Top clips row and a Recently
streamed categories row. Top clips asks `/api/clips?sort=top&limit=4` for the channel and links to the
clips tab sorted top. The categories come from the channel's recordings, newest first, each once, at most
six, and link to their category pages; a recording with no category adds none. A row with nothing to show
is hidden.

| Method and path | Body | Result |
|---|---|---|
| `GET /api/directory` | | `channels`: `name`, `broadcast`, `viewers`, `started_at` (when the directory first saw the stream announced, so a control-plane restart resets it) and the stream's `title`, `category`, `tags`, `language`, `mature` and `avatar_url` from [Channel info](#channel-info) (empty when unset; see [Channel avatar](#channel-avatar)), most watched first; 503 if the relay or database cannot be asked |
| `GET /api/categories` | | `categories`: the categories with a live channel, most watched first: `name`, `slug` (lower case, spaces and hyphens as one hyphen), `channels` live, `viewers`; 503 if the relay cannot be asked |
| `POST /api/directory/heartbeat` | `viewer` (a random ID of 16 to 64 characters), `broadcast`; for a new viewer also `source` and, when `outside`, `referrer` (a host name), see [Broadcast history](#broadcast-history) | 200 `interval_ms`, how long to wait before the next one, and `counted: true` once the source is counted |
| `GET /api/search?q=&limit=` | | Search; see below. 200 with every list empty for an empty `q`; 429 with `Retry-After` past 20 searches then 4 a second from one client; 503 if the database cannot be asked |

**Search** (`GET /api/search`) answers `{query, suggestions, channels, live, categories, clips}`,
every list always present. Matching ignores case and finds `q` anywhere in a name, with names
that start with it first. `channels` are users with the streamer or admin role
(`name`, `broadcast`, `live`, `viewers`, `avatar_url`); `live` is the live streams that match, in the
directory's shape; `clips` are the newest clips, whose recording still exists and which are neither hidden nor deleted, of a matching
channel, made by a matching viewer or with a matching tag name or slug (`id`, `broadcast`, `by`, `duration_ms`, `created_at`,
`page`, `poster`, `views`, and optional `title` and `category`).
`categories` are the categories a channel has set or a recording was made under, once each however case, spaces or hyphens differ (`name`, `slug`, and `channels` and `viewers` live in it now, 0 when none). A one-character `q`
answers `suggestions` only, the channel names that start with it, from one small query and
without reading the relay. Each list is cut to `limit` (default 10, at most 25), `suggestions`
to 5, and `q` to 64 characters. If the relay cannot be asked, channels and clips still
answer, with none live.

The search field's suggestions label each row Channel or Category, show viewers for a live
channel, and end with a row that searches for the typed text. The results page leads with a card
for the channel whose name is the term, ignoring case and a leading `@`; the page asks the API
for the term without that `@`. Category rows show their live channels and viewers from the
`categories` list, so no other request is needed.

**Live status** comes from the relay: `controld` reads its HTTP list of announced
broadcasts (`GET /announced` under `DIRECTORY_RELAY_URL`), at most once a second however
many viewers ask. A channel is a user with the streamer or admin role whose
`<name>.hang` is on that list; other broadcasts, such as the test pattern or a
transcoder's ladder, are not listed. The relay is where viewers get the stream,
so its list covers every way of publishing, drops a stream however it ended and
is still right after `controld` restarts. Connect and disconnect notices from the
ingest gateway were not used: WHIP media does not pass through `ingestd`, so it
cannot tell that a WHIP streamer is gone.

A stream appears within about 3 s of going live and goes within about 3 s of
the relay dropping it. When the relay drops it depends on how it stopped
([services/ingest](../services/ingest/README.md#when-a-stream-ends)): at once
for a clean stop, and after about 5 s for a lost SRT streamer or a WHIP streamer
who vanishes without ending the session, so either stays listed for about 9 s.

A relay that needs a token to subscribe takes it in `DIRECTORY_RELAY_URL` as
`?jwt=`. The token must cover every channel, so never put it in a relay URL that
viewers are given. It is not logged.

**Viewer counts** come from the watch page, which sends a heartbeat while it is
not paused ([web/src/heartbeat.ts](../web/src/heartbeat.ts)), every
`VIEWER_HEARTBEAT` (30 s). A viewer counts until two and a half intervals, 75 s,
pass without one: a closed or paused page drops off within that time, and a page
that resumes is counted again within 30 s. The counts are approximate. Anyone can
send heartbeats, so one client address adds at most 200 viewers (set
`TRUST_PROXY` behind a proxy, or all viewers share its address). They are kept in
memory: each instance counts on its own, and a restart starts from zero.

## Live stats

The strip across the top of the producer desk shows how the streamer's own stream is going.
`GET /api/channel/stats`, for a signed-in streamer or admin, answers for the caller's channel
and no other: `{"live": false}`, or while live

```json
{"live": true, "seconds": 4327, "viewers": 12, "follows": 3,
 "ingest": {"state": "healthy", "kbps": 4500}}
```

`seconds` counts from the start of the stored broadcast (`broadcast_sessions`, which survives a
restart of controld), `viewers` is the directory's count and `follows` is how many follows of
the channel made since that start still stand. They are counts only, and nothing new about a
viewer is recorded. The page asks every 5 s. A streamer can hide tiles; the choice is kept in
the browser, apart for each account, because the server has no store for desk settings.

The bitrate is measured from `ingestd`'s own byte counters, which controld reads every 5 s from
`INGEST_METRICS_URL`, such as `http://127.0.0.1:9103/metrics`: the ingest unit's
`INGEST_METRICS_ADDR`, on loopback. Without the variable every state is `unknown`.

| `ingest.state` | Meaning |
|---|---|
| `healthy` | 1,000 kbps or more over SRT or RTMP |
| `low` | 10 to 999 kbps |
| `none` | less than 10 kbps: nothing is arriving from the encoder |
| `unmeasured` | the streamer publishes over WHIP, whose media goes to the `moq import` listener and never passes through `ingestd` |
| `unknown` | the counters could not be read, or there are not two readings yet |

## Player QoE

`POST /api/qoe` takes the batches of quality-of-experience events that players
send ([web/player](../web/player/README.md#qoe)): startup time, rebuffers,
latency, tier, transport, relay switches, rung and errors. It needs no session, in `control/qoe`:

- A batch must be JSON with the `application/json` media type, at most 32 KiB
  and 100 events, with no unknown fields. Each event is checked against its type:
  known tiers (`stage`, `live`, `fallback`), transports and causes, reasons and error codes, durations of 0 to 1 hour, messages up to
  500 bytes. One bad event refuses the whole batch with 400.
- One client address may send 50 batches at once, then 10 a second, enough for
  about 100 viewers behind it (set `TRUST_PROXY` behind a proxy). Over that it
  answers 429 with `Retry-After`.
- A batch that passes becomes Prometheus metrics (below), is written to
  Postgres and is answered with 204. If Postgres fails, the answer is 503 and the
  player drops the batch.

Each event is a row in `qoe_events`: the receive time, the viewer's own time
(`sent_at`), the session, broadcast, type and tier, and the fields of its type.
`transport` is what carried the picture then, on any event once it had settled; a
`transport` event also has the `cause` that kept the player off a better one
([causes](../web/player/README.md#checking-the-transport)). With
[several relays](#several-relays), `relay` is the relay's ID on a `transport` event. A
`relay` event is a relay the player left: `relay_from`, the `relay` that took over or
NULL when none did, and how the first was lost as its `cause`
([when a relay is lost](../web/player/README.md#when-a-relay-is-lost)). These are empty for
players from before these fields. A controld from before them refuses the new
player's batches, so deploy controld before the web app.
`controld qoe-report` ([below](#qoe-report)) sums them up for a window;
[Retention and storage](#retention-and-storage) says how long they are kept.

With `METRICS_ADDR` set, controld serves these at `/metrics`, for the dashboard
in [deploy/monitoring](../deploy/monitoring/README.md). Their labels are tier,
reason, transport, cause, error code and result only: broadcast names, rungs and relay IDs come from clients,
so they are in Postgres only.

| Metric | Labels | Meaning |
|---|---|---|
| `switchtv_qoe_latency_seconds` | `tier` | Histogram of latency readings |
| `switchtv_qoe_startup_seconds` | `tier` | Histogram of startup times |
| `switchtv_qoe_rebuffer_seconds` | `tier` | Histogram of rebuffers |
| `switchtv_qoe_tier_changes_total` | `tier`, `reason` | Starts on a tier and moves between tiers |
| `switchtv_qoe_transports_total` | `transport`, `cause` | Players that settled on a transport, and what kept them off a better one |
| `switchtv_qoe_relay_switches_total` | `cause`, `to` | Relays players lost or were moved from; `to` is `relay` or `none` |
| `switchtv_qoe_errors_total` | `tier`, `code`, `fatal` | Player errors |
| `switchtv_qoe_batches_total` | `result` | `stored`, `refused`, `limited` or `failed` |

| Method and path | Body | Result |
|---|---|---|
| `POST /api/qoe` | `session` (32 hex digits), `broadcast`, `events` | 204; 400, 413, 415 or 429 |

### QoE report

`controld qoe-report` prints what players measured, from `qoe_events`, as plain
text: the tier each viewer ended on and why viewers fell back to LL-HLS (`relays full` is
those who were told that [no relay had room](#a-full-relay)), the
transport they ended on (WebTransport, WebSocket or LL-HLS) and what kept them off
a better one, the relays they left if any, then
startup, latency, rebuffering and stalls (rebuffers) per viewer-hour per broadcast
and tier. It reads the same
`DATABASE_URL` as the server and, like the other commands, runs the migrations first.

| Flag | Meaning | Default |
|---|---|---|
| `-since` | The window, up to `-to` | `1h` |
| `-from`, `-to` | The window's start and end, RFC 3339 such as `2026-12-11T19:00:00Z` | `-to` now |
| `-broadcast` | One broadcast, such as `alice.hang` | all |
| `-every` | Add two tables over time for each interval this long, such as `1h`: a row per tier, and the viewers by transport | none |

A viewer is a player session. `unknown` in the transport tables is one that left
before a transport settled, or whose player does not report it. The shares count
every session, so a viewer who reloads counts again. A latency reading stands for 5 s of playing, so the
rebuffer ratio is the time spent rebuffering over that time plus the rebuffering,
and a viewer-hour is an hour of that same total.
On the production server, for the last two hours in 10-minute steps:

```sh
sudo -u switchtv env DATABASE_URL='postgres://switchtv@/switchtv?host=/run/postgresql' \
  /usr/local/lib/switch-tv/bin/controld qoe-report -since 2h -every 10m
```

### Hourly live chat timing

Chat timings aren't stored in `qoe_events`. Before the show, start one guest
subscriber on a clock-synced viewer machine. From the repository root with
Node 26 and jq, replace `alice.hang` with the show's broadcast and press Ctrl-C
after the show. Keep the terminal open for the matching QoE query on the production server.

```sh
cd web
npm ci
umask 077
report=$(mktemp)
broadcast=alice.hang
node --no-experimental-webstorage scripts/chat-report.mjs \
  wss://zaal.subcult.tv/connection/websocket "$broadcast" > "$report"
jq . "$report"
sudo -u switchtv env DATABASE_URL='postgres://switchtv@/switchtv?host=/run/postgresql' \
  /usr/local/lib/switch-tv/bin/controld qoe-report -broadcast "$broadcast" \
  -from "$(head -1 "$report" | jq -r .from)" -to "$(tail -1 "$report" | jq -r .to)" -every 1h
```

Each JSON line covers one hour from probe start, grouped by client receipt.
Ctrl-C writes the last partial interval. Compare `subscribedMs` with interval
length to spot gaps. Zero coverage means no observation. Empty intervals have
null percentiles. `count` counts messages received live and `dropped` counts
omissions reported by [server sampling](../deploy/chat/README.md#batching-and-sampling).
The probe never fetches history or writes message text or identities.

p50, p95 and p99 are nearest ranks in milliseconds from server
`received_at_ms` to this client's publication callback. They include processing,
the wait for a batch (default cadence 150 ms), network transit and client
scheduling. The feed has no batch send timestamp to isolate that wait.
Clock skew can produce negative values. Moderator approval can delay delivery.
These samples measure neither sender-to-screen time nor other viewers' delays.

Run `node --test scripts/chat-report.test.mjs` in `web` for a synthetic check.

### Retention and storage

Rows older than `QOE_RETENTION` (14 days by default) are deleted every hour. A
browser sends about one row every 5 s while it plays. Measured on the production server on
2026-12-05 with synthetic rows, for 100 viewers playing all day on ten streams:

| Figure | Value |
|---|---|
| Rows a day | 1.75 million |
| Table and its two indexes, a day | 290 MB (236 MB and 54 MB), 166 bytes a row |
| Held at the default 14 days | about 4 GB |

Size grows with the average number of concurrent viewers and with the days kept:
1,000 viewers around the clock would hold about 40 GB. This leaves out the
write-ahead log and backups. Postgres reuses the space of deleted rows but does
not give it back to the disk, so a shorter retention does not shrink the files by
itself. Each of the Grafana dashboard's queries, which the
[report](#qoe-report) now runs, took at most 0.1 s over the last hour of that
day and 1.9 s over all of it. The metrics above are kept for as long as
Prometheus keeps them, whatever `QOE_RETENTION` is.

## Relay sessions

The relay accepts only tokens signed with its key ([deploy/relay](../deploy/relay/README.md)).
`GET /api/session?broadcast=NAME` gives a viewer one, in `control/session`:

- The token is an EdDSA JWT in the format `moq auth sign` writes. It may
  subscribe to `NAME` and the paths beneath it, such as its renditions, and
  nothing else. It cannot publish.
- It lasts `RELAY_TOKEN_TTL`, at most 10 minutes. The relay closes a session
  whose token has expired, so the player fetches a new token after three
  quarters of the lifetime and moves to it without stopping the picture
  ([web/player](../web/player/README.md#relay-tokens)).
- Every reply carries a new token with its own random `jti`. Viewers need not
  sign in, and the endpoint does not check that the broadcast is live; `NAME`
  must be one path segment of lower-case letters, digits, `.`, `_` and `-`.
- `hls_url` comes from the `HLS_URL` template. The
  [LL-HLS packager](../services/packager/README.md) serves
  `<origin>/{broadcast}/index.m3u8`.
- Without `RELAY_SIGNING_KEY` the endpoint answers 503.

### LL-HLS URLs

With `HLS_SIGNING_KEY`, `hls_url` carries a token for `NAME` and works until it
expires, `HLS_TOKEN_TTL` later, rounded down to a whole minute; `hls_expires_in`
says how long that is. `HLS_URL` must then have `{token}/{broadcast}/` in it, and
controld refuses to start with one and not the other, so a mistake cannot leave
the stream open. The key is an Ed25519 key of its own, in the format of the
relay's (`moq auth generate --algorithm EdDSA`).

The token is `<expires>.<signature>`: Unix seconds, and in base64url the Ed25519
signature of three lines, `zaal-hls-1`, the broadcast and the expiry.
`control/session/hls.go` signs and checks it. The
[edge](../deploy/hlsedge/README.md) explains the choices, turns it on in
production and serves the stream.

To run the local stack with tokens, give `make control` and `make dev` the same
key. `make dev` then starts the relay without anonymous access and the watch page
fetches tokens through `/api/session`:

```sh
.tools/bin/moq auth generate --algorithm EdDSA --out .tools/relay-signing.jwk
RELAY_SIGNING_KEY=$PWD/.tools/relay-signing.jwk make control
RELAY_SIGNING_KEY=$PWD/.tools/relay-signing.jwk make dev   # in another terminal
```

### Several relays

With `DELIVERY_CONFIG` set to a JSON file, each viewer gets a relay picked by region and
health (`control/delivery`) in place of `RELAY_URL`, and the reply names it in `relay`.
Without it, every viewer gets `RELAY_URL` and the reply has no `relay`.

```json
{
  "relays": [
    {"id": "eu-1", "region": "eu", "vendor": "own", "url": "https://eu-1.example.com", "health_url": "https://eu-1.example.com/health", "weight": 2},
    {"id": "eu-2", "region": "eu", "vendor": "own", "url": "https://eu-2.example.com", "health_url": "https://eu-2.example.com/health", "weight": 1},
    {"id": "us-1", "region": "us", "vendor": "own", "url": "https://us-1.example.com", "health_url": "https://us-1.example.com/health"}
  ],
  "regions": [{"id": "eu", "countries": ["DE", "FR", "NL"]}],
  "default_region": "us"
}
```

- `vendor` is `own` for our relays and the vendor's name for any other, which needs
  [more settings](#another-vendors-relay). At least one relay must be `own`. IDs, regions and vendors are lower-case letters, digits and hyphens.
- Relays that rank the same share new viewers by `weight`, a whole number, 1 if left out. At 0
  a relay keeps the viewers it has and gets new ones only when no other relay they may use is
  healthy and has [room](#a-full-relay).
- `regions` lists each region's countries as ISO 3166-1 alpha-2 codes. Viewers from other
  countries, or from nowhere known, belong to `default_region`.
- controld reads the file at start, and refuses to start on a mistake in it, an unknown field
  included. Restart controld after a change.

**The choice.** Healthy relays of our own in the viewer's region come first, then our own in
other regions, then another vendor's. [Full](#a-full-relay) relays come after those, then
relays that are down, and the relays the player names in `failed` last. There is always an answer: when every relay looks down, controld's
own network may be the fault.

**Renewals.** A player sends `relay=ID`, the relay it is on, when it renews its token, and
keeps that relay while it is healthy, whichever region or vendor it belongs to. If every relay
looks down it keeps it too. `failed=ID`, once for each, names relays the player just lost; it
wins over `relay`. The [web player](../web/player/README.md#when-a-relay-is-lost) sends both, and
remembers a failed relay for three minutes.

**A slow relay.** An overloaded relay can still answer everybody, its health check too, while
the pictures it sends stutter. `slow=1` beside `relay=ID` says that this happens to the viewer.
Any other healthy relay they may use then comes first, in the order above, if it has room. If
there is none the reply names the same relay again, and the player goes to LL-HLS. In any second
one in a hundred of a relay's sessions may leave it like this, by its last
[reading](#a-full-relay), or five when that is more or unknown. All of them at once would make
the next relay slow too, and the first one recovers once enough have left. The report changes
nothing for others, except that anyone can use up those places with false ones; viewers who are
refused go to LL-HLS, as they would without a second relay.

**Region.** The viewer's country is Cloudflare's `CF-IPCountry` header, read only with
`TRUST_PROXY`. It is used for this one choice, and neither it nor the address is stored or
logged.

**Health.** controld asks for each `health_url` every 5 s on a new connection and expects a 2xx
within 3 s; it follows no redirect. Three failures in a row take a relay out, at most 18 s after
it stops answering. Five passes in a row bring it back. The first check after a start counts at
once. [deploy/relay](../deploy/relay/README.md#health-check) says what to request and what it
does not show.

**A lost region.** A region that dies takes all its relays along, and 18 s is too long for the
viewers it had. So a `failed` relay makes controld check every relay in that relay's region at
once, for at most a second, and the reply waits until the relay it would name has answered.
One that does not answer comes after every other relay that is up, for new viewers too, until
a check passes. With one relay dead and the rest of its region alive, the reply names one of
the rest. The report itself moves nobody else: anyone can send one, and false ones cost each
relay of the region at most one check a second.

**Private streams.** `delivery.Privacy` is the one rule for which streams must stay on our own
relays, even when all of those are down or failed. No live stream is private today, so controld
sets no rule: a mature stream is public behind a warning, and private playlists hold recordings.
A feature that adds private streams sets `Broker.Privacy`, and publishing to another vendor must
ask the same rule. A stream whose privacy cannot be read counts as private.

At `/metrics` (`METRICS_ADDR`), by relay ID:

| Metric | Labels | Meaning |
|---|---|---|
| `switchtv_relay_healthy` | `relay` | 1 while the relay passes its checks |
| `switchtv_relay_sessions_total` | `relay`, `kind` | Sessions handed out: `new` to the relay, `slow` to it from a relay that stuttered, `renewal` on it, or `full` when the viewer was told to start on LL-HLS |
| `switchtv_relay_full` | `relay` | 1 while the relay is at its [capacity](#a-full-relay). Only for relays that have one |
| `switchtv_relay_load_ratio` | `relay` | Share of its capacity in use. Absent while controld cannot read it |
| `switchtv_relay_viewer_token_expires_timestamp_seconds` | `relay` | When the token that another vendor's viewers get runs out |

#### A full relay

A relay of our own may have a `capacity`, and then a `usage_url` where it says how much of that
is in use. Without them nothing here applies: the relay is never full.

```json
{
  "id": "eu-1", "region": "eu", "vendor": "own",
  "url": "https://eu-1.example.com", "health_url": "https://eu-1.example.com:8443/health",
  "capacity": {"mbps": 7000, "sessions": 4000}, "usage_url": "https://eu-1.example.com:8443/usage"
}
```

- **`capacity`** is `mbps`, what the relay sends to everyone in Mbit/s, `sessions`, every
  connection it has, or both. The relay is full at whichever it reaches first. `mbps` protects
  the network port, and the processor from viewers of high renditions. `sessions` protects the
  processor from many viewers of low ones, who cost half as much processor as a viewer of a
  high one for a small part of the bits. Take both from a load test of that server, and leave
  room below what it managed. `sessions` includes publishers and links to other relays.
- **`usage_url`** is the relay's own metrics page when it runs on controld's machine,
  `http://127.0.0.1:9101/metrics`, and `/usage` of its
  [relayhealth](../deploy/relay/README.md#how-busy-a-relay-is) when it does not. The relay's
  `[stats]` must be on. With them off it looks empty and is never full; controld says so in its
  log when it starts reading a relay without sessions.

A new viewer goes to a full relay only when no other relay they may use has room. A drained
relay, one in another region or another vendor's comes first. When none has room, the reply
still names a relay, and `moq_retry_in` beside it: play `hls_url`, and ask again after that many
seconds. A player that does not know the field connects to the relay, as before. Without an
LL-HLS address the field is left out, because a full relay is better than nothing.

- *Viewers already there stay.* A renewal on a healthy relay is granted however full it is. A
  viewer on a relay that is down moves only to one with room.
- *Between readings.* controld reads each relay every 2 s and adds the viewers it has sent there
  since, at 4 Mbit/s each, so a crowd that arrives within a second does not all go to one relay.
  It counts those of the last few seconds twice for a moment, and so may find a relay full
  slightly early while many arrive.
- *Opening again.* A full relay gets new viewers once its load is at 90 % of its capacity or
  less, so that it does not open and close with every viewer who leaves.
- *Asking again.* `moq_retry_in` is random between 2 and 4 minutes: 200,000 viewers on LL-HLS
  ask about 1,100 times a second. Each who is let in counts at once, so they cannot fill a relay
  past its capacity.
- *A relay that cannot be read* keeps its last reading for three tries, 6 s or a little more, and
  then counts as having room. A broken metric must not send everyone to LL-HLS, and a relay that is
  really in trouble also fails its health check. `switchtv_relay_load_ratio` is then absent and the log has the
  reason.
- *Limits.* Anyone can call `/api/session`, and each call that is given a relay counts as a
  viewer for up to 6 s. Someone who calls it very often can make the relays look full, and
  new viewers then start on LL-HLS. Viewers whose player knows nothing of `moq_retry_in` are
  not held back.

`hls_only=1` in the request says that the player wants only a new `hls_url`, so it takes no
place on a relay.

#### Another vendor's relay

A relay that someone else runs takes the vendor's tokens, not ours, and has only the streams
that [forwardd](../services/forward/README.md) publishes to it:

```json
{
  "id": "cloudflare-eu", "region": "eu", "vendor": "cloudflare", "weight": 0,
  "url": "https://draft-18.cloudflare.mediaoverquic.com/{token}",
  "publish_token_file": "/run/credentials/switch-tv-forward.service/publish_cloudflare-eu",
  "viewer_tokens": {
    "cloudflare_api": "https://api.cloudflare.com/client/v4/accounts/ACCOUNT/moq/relays/RELAY/tokens",
    "api_token_file": "/run/credentials/switch-tv-control.service/cloudflare-api",
    "state_file": "/var/lib/switch-tv-control/viewer-tokens-cloudflare-eu.json"
  }
}
```

- `{token}` in `url` is where the token goes. The file names the files that hold secrets and
  holds none itself. controld reads `api_token_file`, and only forwardd reads
  `publish_token_file`.
- `health_url` may be left out, as Cloudflare documents none. The relay then counts as healthy,
  and forwardd's reports are the check.
- **Who is sent there.** Viewers of a stream that is public and on offer there now, by the
  choice above. forwardd reports what is on offer over `POST /internal/delivery` about twice a
  second, and a report counts for 3 seconds, so if forwardd stops, new viewers stop going there.
- **The reply.** `relay_url` already holds the vendor's token and `token` is empty: a token
  that controld signs never goes to another vendor. `expires_in` is as for our own relays, so
  that players come back in time for the next token.
- **The viewers' token** can only subscribe, covers the vendor's whole relay and is shared by
  every viewer. controld makes a new one each day, and revokes the old one 30 minutes after
  the last viewer got it; players renew after 10 minutes at most. A token also runs out by
  itself after 3 days, which is how long the vendor's API may be down, less a day and the
  overlap. Without a token that is good for longer than the overlap, no viewer is sent there.
- **`state_file`** keeps the current token over a restart. It is a secret, mode 0600. To
  replace the token at once, stop controld, delete the file and start it: controld then
  revokes every token in the vendor's list that it labelled `zaal viewers ID`. Sessions already
  open keep playing on Cloudflare.
- Only one controld may use a vendor's relay ID, because each revokes the tokens it does not
  know. Cloudflare allows 10 tokens on a relay; this uses 2, and 1 for forwardd.

The client for Cloudflare's token API (`control/delivery/cloudflare.go`) was written from its
documentation as of 2026-12-23 and has only been run against a fake of it
(`control/internal/vendortest`).

### Several CDNs

`cdns` in the same file (`DELIVERY_CONFIG`) lists the ways LL-HLS reaches viewers, in place of
`HLS_URL`. Each reply then has one CDN's address in `hls_url` and its ID in `cdn`. Without
`cdns` nothing changes. The file may list relays, CDNs or both; what it leaves out comes from
`RELAY_URL` or `HLS_URL`.

```json
{
  "cdns": [
    {"id": "bunny", "vendor": "bunny", "url": "https://hls.example.com/{token}/{broadcast}/index.m3u8", "weight": 9},
    {"id": "cloudfront", "vendor": "cloudfront", "url": "https://hls2.example.com/{token}/{broadcast}/index.m3u8", "weight": 1},
    {"id": "edge", "vendor": "own", "url": "https://zaal.example.com/hls/{token}/{broadcast}/index.m3u8", "weight": 0}
  ],
  "cdn_check": {"broadcast": "probe.hang", "max_error_percent": 10}
}
```

- `vendor` is `own` for an [edge of ours](../deploy/hlsedge/README.md). At least one CDN must be
  `own`: private streams go to no other, by the same rule as for relays.
- `url` is what `HLS_URL` would be, and absolute, because controld checks the address viewers get.
- `weight`, a whole number, 1 if left out, is the CDN's share of new viewers. It is where cost
  comes in: controld knows no prices. At 0 a CDN gets viewers only when no other is healthy.
- `cdn_check` may be left out; its values above are the defaults. `broadcast` is a stream that is
  always on. `max_error_percent` is 10 to 50.

**The choice.** New viewers are split between the healthy CDNs by weight. A player that sends
`cdn=ID`, the CDN it is on, stays there while that is healthy and its weight is not 0. A relay
with weight 0 keeps its viewers; a CDN does not, because a player changes CDN between two
requests without a pause, so a drained CDN is empty once the last URL has run out
(`HLS_TOKEN_TTL`). `failed_cdn=ID`, once for each, names CDNs the player just lost, and wins over
`cdn`. The [web player](../web/player/README.md#when-a-cdn-is-lost) sends both.

**Errors.** Every 2 s controld plays a moment of the check stream through every CDN, as a new
viewer would: the playlist, the smallest rendition's playlist and its newest part, on a new
connection and within 3 s. A CDN whose requests fail more often than `max_error_percent` over the
last 30 s, and at least three times, gets no new viewers. It comes back once its error rate has
been at half of that or less for a minute, about 90 s after a failure ends. A CDN that fails the
first check after a start is out at once.

- *Limits.* One that fails altogether is out within 33 s at any threshold. One that fails now and
  then is a matter of chance, over some 45 requests. At the default threshold of 10 %, 999 in
  1,000 are out within 60 s if they fail 20 % of requests, 97 in 100 at 15 %, and 8 in 10 at
  10 % itself.
- *A stream that is not live* is a 404 from every CDN, and no error. A 404 from one while another
  plays the stream is one.
- *Not seen:* a fault in a place controld's requests do not pass, since a CDN answers from the
  location nearest to it, and a playlist that no longer moves on while its parts still load.
  `failed_cdn` is what helps the viewers there.
- *Viewers' reports are not used.* Anyone can send QoE events and `failed_cdn` without signing
  in, so counting them would let anyone switch a CDN off. `failed_cdn` changes only the answer to
  the request it is in.
- *Cost.* With `probe.hang`, which is 3 Mbps and has one rendition, about 5 GB and 130,000
  requests a day for each CDN.

**When every CDN is out,** viewers get the ones with the fewest errors, by weight among those
within ten points of the best, and stay where they are on a renewal. The fault is then most
likely the origin or controld's own network, which no choice avoids. `HLS_URL` is not a way out:
it has the same origin, and one server of ours could not carry the viewers of every CDN. To have
such a last resort anyway, list it with weight 0, as above.

At `/metrics`, by CDN ID:

| Metric | Labels | Meaning |
|---|---|---|
| `switchtv_cdn_healthy` | `cdn` | 1 while it gets new viewers |
| `switchtv_cdn_check_error_ratio` | `cdn` | Share of the check's requests that failed in the last 30 s |
| `switchtv_cdn_check_requests_total` | `cdn`, `result` | The check's requests: `ok`, `error`, or `offline` when no CDN has the stream |
| `switchtv_cdn_sessions_total` | `cdn`, `kind` | Addresses handed out: `new` to the CDN, or `renewal` on it. Every session gets one, also of viewers who watch over a relay |

[deploy/hlsedge](../deploy/hlsedge/README.md#two-cdns) has the steps to add a second CDN and a
test in which one of two fails.

## Stage

Stage rooms are LiveKit rooms where a streamer talks with guests in under 300 ms
(spike S7). LiveKit admits only holders of a token signed with its API secret,
and `controld` issues them, in `auth/stage.go` and `internal/livekit`:

- Each streamer or admin has one room, named after them in lower case. LiveKit
  makes it when the first participant joins.
- `POST /api/stage/invites` makes an invite link,
  `<PUBLIC_URL>/stage.html#invite=<token>`. The token is random (256 bits) and
  stored as its SHA-256. The link works for anyone who has it until it expires,
  after an hour by default (5 minutes to 24 hours with `expires_in`), or until
  the streamer revokes their links. A streamer who loses the role loses their
  links too. The stage page offers 15 minutes, 1 hour, 8 hours or 24 hours, has a
  Copy button, and says before the first invite and above a guest's Join that
  guests appear in the broadcast and its recording. There is no way to revoke one
  link: `DELETE /api/stage/invites` stops all of a streamer's links.
- `POST /api/stage/join` turns a valid invite into a guest token. Guests need no
  account; they pick a name with the same rules as display names, and each join
  gets a new identity, `guest-<invite>-<random>`, where `<invite>` is the first 8
  bytes of the invite's SHA-256 in hex, so that [removing](#muting-and-removing-guests)
  the guest can revoke it. Refusals are 403, and the endpoint has the same
  per-address limit as sign-in.
- A guest's join token lasts 1 minute, and the others' 10 minutes: that is how
  long a token may wait before it is used, and the page uses it at once. LiveKit
  renews tokens while the participant stays, so an invite that expires or is
  revoked stops new guests only; the room's own limit (10 participants in
  [deploy/stage](../deploy/stage/README.md)) bounds a leaked link.
- What a token allows depends on its role:

  | Role | Publishes | Seen by others | Issued |
  |---|---|---|---|
  | `streamer` | camera, microphone, screen share, data | yes | to the streamer |
  | `guest` | camera, microphone, data | yes | for an invite |
  | `compositor` | nothing | no | to the [Stage mixer](../services/mixer/README.md), on the internal API |
  | `front_row` | nothing | no | for a front-row seat |

  The role is also the participant attribute `role`, which the stage page shows.
- Without `LIVEKIT_API_KEY` the stage endpoints answer 503. Invites and tokens
  are not logged; making and revoking invites are logged with the user ID.

### Producer desk mix commands

Owners use **Mix commands** on the producer desk. Moderators can open the
same panel from the channel’s moderation page or use
`/desk?channel=alice`. That view omits owner settings. Controld checks
the current owner, platform role and channel grant for every command.
Moderator requests go to the chat audit log.

Send `POST /api/channels/{channel}/commands` with a JSON body such as
`{"action":"scene","value":"brb"}`.

| Action | Value | Effect |
| --- | --- | --- |
| `scene` | `starting`, `brb`, `ending` | Switch the presentation and enable scenes. Keep the existing title, timer and links. |
| `scene` | `live` | Clear the presentation. |
| `show`, `hide` | `names`, `ticker`, `alerts`, `scenes` | Change just this layer. |
| `play` | A library file ID or channel emote code | Show the image or muted, looping video over the mix. |
| `remove` | Omit the value | Clear the media layer. |

Owners upload under **Mix commands**. PUT the raw file to
`/api/channels/{channel}/media?name=card.png`. Owners and moderators can
GET the library at the same path and pass a returned `file` to `play`.
Commands never fetch a supplied URL. A file can be up to 50 MiB and 8192
pixels on each side. Controld checks the bytes for PNG, JPEG, GIF or WebP,
or uses ffprobe on stdin to identify H.264 MP4 or VP8/VP9 WebM.

The emote bucket holds `media/<channel>/<file>`. Anyone with the random
`/api/media/{file}` URL can read the file while its database row exists.
Deleting the channel immediately removes the rows and queues the objects
for deletion. Controld checks the queue at startup and every minute, up to
100 objects per pass. Failed deletions stay queued for retry.

A command starts pending in `streamctl_commands`. The transaction saves the
mix change and marks it done, or records a failed command with a reason
the desk displays. Done means the mix state was saved. It does not confirm
that a Stage room is broadcasting. A `mix.changed` channel event tells the
compositor to read the new state even with alerts off. The compositor also
refreshes every second to recover missed events.

### Muting and removing guests

The host can mute a guest's microphone or remove a guest, from buttons on the
guest's tile (`auth/stageguests.go`). controld does it through LiveKit's
RoomService, on the same host as `LIVEKIT_URL` (ws to http, wss to https), with
a token signed for the call that grants room admin for that one room and
nothing else, and lasts a minute (`livekit.AdminToken`). The routes are signed-in
and cross-origin protected like the rest:

- `POST /api/stage/rooms/{room}/guests/{identity}/mute` mutes the guest's
  microphone. They are told ("The host muted your microphone") and can unmute
  themselves, as on a call. A guest who is already muted stays muted (204), and
  one with no microphone track gets 409.
- `DELETE /api/stage/rooms/{room}/guests/{identity}` disconnects the guest and
  deletes the invite they joined with, so the link admits no one. It answers
  `{"invite_revoked": true}`; a guest from before identities named their
  invite, or whose invite expired and was pruned, has none to revoke. Other
  guests who came in on the same link stay until they are removed too. The
  invite goes first, so a guest cannot return while a failed removal is tried
  again. The guest's page says "The host removed you from the stage".

Who may do it:

1. The caller is signed in as a streamer or an admin (401 signed out, 403
   otherwise).
2. `{room}` is their own room, their name in lower case. Anyone else gets 403,
   admins and other streamers included: an admin has no say in another
   streamer's room.
3. `{identity}` is a guest's: `guest-…` as above (400 otherwise), listed in the
   room by LiveKit with the role `guest` (404 when not there). The host, the
   Stage mixer and front-row viewers are never targets.

LiveKit has no ban. A removed guest's join token has expired by the time they
could use it (1 minute), and their invite is revoked, so they cannot come back
on the link. LiveKit hands a participant fresh tokens while they stay; a guest
who copied one of those out of their browser might rejoin with it until it
expires, which is at most 10 minutes. Nothing here can recall it.

### Front row

A few viewers of a stream may watch its Stage room directly, as hidden
participants who only subscribe, for the lowest delay; everyone else stays on
MoQ or LL-HLS. `auth/frontrow.go` hands out the seats:

- The room of broadcast `alice.hang` (or of a rendition such as
  `alice.hang/transcode.hang`) is `alice`'s.
- A room is live while someone publishes in it. controld asks LiveKit for its
  rooms (`ListRooms`, on the same host as `LIVEKIT_URL`) at most every 2 s,
  however many players ask. If LiveKit cannot be reached, no room is live.
- Each room has `STAGE_FRONT_ROW_SEATS` seats, 5 by default. A seat is a lease:
  the player renews it every 10 s and gives it back when it leaves; a seat not
  renewed for 30 s, as when a tab closes, comes free. A viewer over the cap gets
  409 and stays on MoQ.
- Seats are kept in controld's memory, like viewer counts, so a restart frees
  them all. Players whose renewals then get 404 leave the room.
- Taking a seat needs no account and has the same per-address limit as sign-in.
  The seat ID is random (128 bits) and only its holder knows it. One address may
  hold at most 2 seats of a room; a third gets 409.
- Front-row viewers count against LiveKit's participant limit for the room (10
  in [deploy/stage](../deploy/stage/README.md)): 5 seats leave room for the
  streamer, the compositor and three guests. Raise both together.

## Past broadcasts

`control/vod` plays back what the [recorder](../services/recorder/README.md)
stored. A channel page's videos tab lists a stream's finished broadcasts (sorted recent or popular, the sort in `&sort=popular`), and
each opens `/vod.html`, which plays it in hls.js (or Safari's own player) and
[replays its chat](../web/chat/README.md#beside-a-recording). None of the
endpoints that play or list needs a session, except to see a hidden recording.

**The offline card.** The watch page of a channel that exists (`GET /api/channels/{channel}/info`
answers) and that `/api/directory` does not list shows a card in the player's 16:9 frame, where it
used to show an empty player that said "connecting". The card says Offline, names the channel with
its avatar, links to the channel's newest finished recording as "Last broadcast: title, age" (the
age counts from the end of the recording; the title is left out when the recording has none), and
has the Follow button with its notification bell. A channel with no recording has no link. The page
asks the directory every 10 s and swaps the card for the player when the channel is listed, with no
reload. A channel that was live on the page gets the card only after two answers in a row leave it
out, so a short reconnect does not flash it; it no longer carries on into its recording. A
broadcast that is no one's channel, such as the test pattern, and a page opened on a recording or
a clip keep the player. The chat column stays as it was.

| Method and path | Result |
|---|---|
| `GET /api/vods?broadcast=NAME[&live=1][&category=NAME]` | `recordings`, newest first: `id`, `started_at` (capture time of the first frame, or null), `duration_ms`, `playlist`, `views` (plays of the finished recording, counted when its multivariant playlist is fetched), `title` and `category` (what the channel said when the list or a play first saw the recording, left out when unset; the live recording is listed while its stream is live); with `live=1`, the recording the stream is making now comes first, with `"live": true`; `category` keeps the recordings under that category, as a name or slug in any case; 503 without a bucket |
| `GET /api/vods[?category=NAME]` | With no `broadcast`: the newest 24 finished recordings of any stream, or only those made under that category (a name or slug, any case), as the stats table knows them (a recording has a row once a list or play saw it), each as above plus `broadcast`; 503 without a bucket |
| `GET /api/vods/{broadcast}/{recording}/index.m3u8` | Multivariant playlist: every video rendition, the source first, with the sound as their audio group |
| `GET /api/vods/{broadcast}/{recording}/download.mp4` | The recording as one file, for its streamer and admins; see [below](#downloading-a-recording) |
| `GET /api/vods/{broadcast}/{recording}/{rendition}/index.m3u8` | Media playlist: `EXT-X-PLAYLIST-TYPE:VOD` and `ENDLIST` when finished, `EVENT` and no `ENDLIST` while the recording is in progress |
| `GET /api/vods/{broadcast}/{recording}/{rendition}/{init or segment}` | The object from the bucket, `Range` passed through |
| `PATCH /api/vods/{broadcast}/{recording}` | The channel's streamer renames (`title`, 1 to 140 characters) or hides and shows (`hidden`) a finished recording; 204, 401 signed out, 403 for anyone else, 409 while it is being recorded |
| `DELETE /api/vods/{broadcast}/{recording}` | The channel's streamer deletes a finished recording; 204, with the same refusals |

- **Finished** means the source rendition's `index.json` says `ended`, or was
  last written more than 5 minutes ago (the recorder rewrites it every minute
  while it records, so its recorder stopped before the broadcast ended). The
  list offers only finished recordings, plus, on `live=1`, the newest one if
  it is in progress and its newest segment is under 30 s old; it looks at the
  newest 50 of a stream.
- **A recording in progress** is played as it grows, so a player can rewind a
  live stream (#165). Its playlists are `EXT-X-PLAYLIST-TYPE:EVENT`: segments
  are only ever added, and there is no `ENDLIST` until the recording is
  finished, when the same URL answers a VOD playlist. controld reads
  `index.json`, which the recorder rewrites once a minute, then HEADs each
  segment written since and reads its `x-amz-meta-*` values (as `liveIndex`
  does for live clips), and keeps the result for 2 s. After that, a reload
  carries on from the kept index and HEADs only the segments written since.
  However many viewers reload, the bucket sees one HEAD per new segment and
  rendition, plus one that finds nothing, every 2 s. Segments are fetched
  through the same route as a finished recording's, and the newest ones play
  before `index.json` lists them. Playlists carry `Cache-Control: max-age=1`.
  A rendition with no `index.json` yet is found from its folder, so a
  recording plays from its first segment. The newest stored segment ends 1 to
  5 s behind the live picture (`make e2e-record` measured 1.3 s at best, 3.4 s
  at the median, 5.3 s at worst: a 4 s segment and its upload), and the kept
  index adds up to 2 s, so the newest playlisted segment is up to about 7 s
  behind.
- **Playlists** come from each rendition's `index.json`. Each segment carries
  `EXT-X-PROGRAM-DATE-TIME` from its stored capture time, and runs up to the
  start of the next, so a gap a recorder restart left stays in the timeline:
  position plus the first capture time is the capture time of the picture
  everywhere. A player has to skip the missing media in the gap; hls.js's gap
  handling should, but no test plays a recording with a gap. `BANDWIDTH` is the highest segment's bitrate, and `CODECS` and
  `RESOLUTION` come from each rendition's initialization segment. A new
  initialization segment mid-recording gets `EXT-X-DISCONTINUITY`.
- **Segments pass through controld.** It signs its reads of the bucket with
  Signature Version 4 (`internal/s3`), and answers with
  `Cache-Control: public, max-age=31536000, immutable`, since segments never
  change. Proxying was chosen over handing out presigned R2 URLs because the
  bucket has no public domain or CORS rules yet (#127): proxied media stays on
  the page's origin, so it needs no CORS and passes the watch pages'
  cross-origin isolation, no URL expires in the middle of a long recording, and
  the credentials never reach browsers. The cost is that every byte of VOD
  passes through controld. Once the bucket has a public custom domain, the
  media playlists can point their segments at it, and controld serves only the
  playlists; that is not built.
- `index.json` files of finished recordings and parsed initialization segments
  are cached in memory for a day, everything else for 10 s (a live
  recording's index for 2 s, and 5 minutes to carry on from), up to 4,096
  entries. The list endpoint takes 30 requests from a client address at once,
  then one a second.

### Managing recordings

The dashboard's **Recordings** section (`/desk#recordings`) lists the streamer's finished
recordings, the newest 50, and [downloads](#downloading-a-recording), renames, hides and deletes
them.

- **A hidden recording** is off the channel page, the lists, link previews and followers'
  videos, and its playlists and poster answer 404, except to its streamer and admins. Their
  list carries it with `"hidden": true`, and those answers are `Cache-Control: private,
  no-store`. The web app leaves it out of the channel page for them too; its link still plays.
  A browser or cache that already holds a file may keep serving it: playlists for 5 minutes,
  posters for an hour, segments for as long as it keeps them.
- **A deleted recording** is gone for everyone at once. controld then removes its objects
  from the bucket in the background, so the bucket key it reads with must also be allowed to
  delete. If that is interrupted or refused, the hourly sweep tries again.
- **Clips keep playing** in both cases. A clip copies no media, so the segments and
  initialization segments that a clip plays stay readable, and stay in the bucket after a
  deletion until the clips that play them are deleted too. A segment is kept whole, so up to
  a few seconds on either side of a clip stay fetchable by someone who has its address.
  Playlist entries that are a stretch of the recording, not a clip, stop playing, and its
  [highlights](#highlights) are removed.

### Downloading a recording

`GET /api/vods/{broadcast}/{recording}/download.mp4` is a finished recording as one MP4 file, the
`source` picture and the sound as they were sent, for the channel's streamer and admins. A hidden
recording downloads too; a deleted one answers 404, and one still being recorded 409.

- **Nothing is stored or encoded.** controld makes the file as it sends it, from the stored
  segments: a header, an index to seek by, then each segment as one fragment, picture and sound
  in turn. Each keeps its size, so the length is known at the start and a browser that lost the
  connection asks for the rest (`Range`, with the `ETag`).
- **It is a fragmented MP4 (H.264 with AAC from OBS).** ffmpeg, Chromium and Apple's media
  framework read it, with picture and sound in step also after a gap in the recording. Should an
  editor refuse it, `ffmpeg -i download.mp4 -c copy plain.mp4` makes a plain one without encoding.
- **All downloads share 50 Mbit/s** (`downloadRate` in `vod/download.go`), so that they take
  little from the people watching live: an hour at 3 Mbit/s is 1.4 GB and four minutes. At most
  16 run at once; the next answers 503. A connection that takes nothing for a minute is closed.
- **A broadcast whose format changed part way**, such as sound from AAC to Opus, answers 422,
  since one file cannot hold both. A new picture size is no such change.

### Recordings on YouTube

A streamer links their YouTube channel in the dashboard's **Recordings** section, and controld
uploads recordings there, one at a time: one they choose, or, once they turn it on, each that ends
from then on. The video is the [download's file](#downloading-a-recording), and the streamer sets
who may see it: only they (the default), anyone with the link, or everyone.

- **Automatic uploads** are off at first. They wait until a recording has not been written for half
  an hour, because the recorder goes on with the same one after a restart. A recording shorter than a
  minute is left out, and so is a hidden one.
- **Taking an upload back:** hiding or deleting the recording or unlinking the channel stops one that
  has not finished, and so does turning automatic uploads off, for those that were sent that way.
  Showing the recording again does not send it; the streamer can. Who may see the videos counts for
  every upload that has not finished, which then starts again. What YouTube already has stays there,
  and the dashboard says so.
- **An upload carries on** after a restart or a lost connection from what YouTube has. It shares
  the 50 Mbit/s of the downloads. A failed try is repeated after a minute, then two, up to an hour,
  for about two days.
- **A recording being uploaded, waiting for it, or still processed by YouTube** is not deleted under
  the [channel's own limit](#how-long-recordings-are-kept), only by the platform's rule. One that
  YouTube has is not among those the streamer is warned of.
- **What stops an upload** shows beside the recording. `quotaExceeded` (Zaal's own limit) and
  `uploadLimitExceeded` (the channel's) wait and go on by themselves. A link that YouTube no longer
  accepts stops all of the channel's uploads until the streamer links again; then they go on. A
  video that YouTube refuses fails, and the streamer can send it again.
- **The refresh token** and the address of an unfinished upload are sealed with AES-256-GCM under
  `TWO_FACTOR_KEY`, and neither is logged. Under a new key every streamer has to link again.
  Unlinking also revokes the token at Google.

It is off until the operator makes an OAuth client:

1. In the [Google Cloud console](https://console.cloud.google.com/), make a project and enable the
   **YouTube Data API v3**.
2. Set up the OAuth consent screen for external users, with the scopes
   `https://www.googleapis.com/auth/youtube.upload` and
   `https://www.googleapis.com/auth/youtube.readonly` (the channel's name, and whether YouTube could
   process a video).
3. Make an OAuth client of the type **Web application**, whose redirect URI is
   `<PUBLIC_URL>/api/channel/youtube/callback`.
4. Set `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET` to its two values and restart controld.
5. Publish the consent screen. While it is in testing, only the accounts named there can link, and
   Google ends each link after 7 days. Until Google has verified the app, streamers see a warning
   and at most 100 can link.

The API takes 100 uploads a day for the whole project; ask Google for more if uploads wait.

| Endpoint | Body | Answers |
|---|---|---|
| `GET /api/channel/youtube` | | For the signed-in streamer: `available` (false when it is not set up), `channel` (`id`, `title`, or null), `auto`, `privacy`, `problem` when the link no longer works, and `uploads`, an object by recording ID of `state` (`waiting`, `uploading`, `processing`, `done` or `failed`), `percent`, `url` and `note`; 401, 403 |
| `PATCH /api/channel/youtube` | `auto`: true or false; `privacy`: `private`, `unlisted` or `public`; one or both | The same, after saving; 400, 401, 403, 409 without a link, 415, 503 when it is not set up |
| `DELETE /api/channel/youtube` | | The same, after unlinking; 401, 403, 503 |
| `POST /api/channel/youtube/link` | | `url`, Google's consent page, and a cookie for the way back; 401, 403, 503 |
| `GET /api/channel/youtube/callback` | | Google sends the streamer here. 303 to `/desk?youtube=<outcome>#recordings`: `linked`, `refused`, `scopes` (not all allowed), `no-channel`, `expired` (signed out, or another browser or too late) or `failed` |
| `POST /api/vods/{broadcast}/{recording}/youtube` | | 202: the recording is sent, or sent again after it failed or was taken back; 401, 403, 404, 409 without a working link, when it was sent already or is still being recorded, 503 |

### Highlights

A highlight is a stretch of a finished recording, up to 2 hours, that the channel's streamer
keeps under a title. They save one from the recording's own page (**Save a highlight**, below
the player), typing the times or taking them from where it is playing. It shows on the channel's
videos tab under **Highlights** (`/@<channel>?tab=videos&filter=highlights`) and plays on the
recording's page from `t` to `end`, pausing there.

It copies no media, so it lasts as long as its recording: deleting the recording removes it, a
hidden recording's highlights are listed only to the streamer and admins, and one whose
recording the bucket's lifecycle rule removed is no longer listed. The watch page finds only a
channel's newest 50 recordings, so an older one's highlight does not play.

| Endpoint | Body | Answers |
|---|---|---|
| `GET /api/highlights?broadcast=NAME` | | `highlights`, newest first: `id`, `broadcast`, `recording`, `title`, `start_ms`, `end_ms`, `created_at`, `poster`, and `hidden` when the recording is |
| `POST /api/highlights` | `broadcast`, `recording`, `start_ms`, `end_ms` (positions in its playlist), `title` | 201 the highlight; 400 for a range or title it cannot take, 401, 403 for all but the channel's streamer, 404, 409 while the broadcast is still being recorded |
| `DELETE /api/highlights/{id}` | | 204; 401, 403, 404 |

The dashboard's **Recordings** section lists them too, and removes them.

### How long recordings are kept

The streamer chooses in the dashboard's **Recordings** section how long the channel keeps past
broadcasts: 7, 14 or 30 days. A channel that chose nothing gets 30, which is the bucket's
lifecycle rule (#127): it removes every recording after 30 days whatever the channel chose.
controld does not set the rule: `platformDays` in `control/vod/retention.go` states it, and the
two change together.

controld runs the job once a day, first an hour after it starts. It deletes each recording of a
channel with a shorter limit whose `source/index.json` the recorder last wrote longer ago than that,
going by the bucket's clock, so a publisher's wrong clock cannot age a recording. It deletes
every such recording, not only the newest 50 the lists show, hidden ones too, in the same way
as [the streamer deleting it](#managing-recordings): clips keep playing, and stretches in
playlists or a featured recording do not.

- **A recording with highlights** is never deleted by the job. The bucket's rule still removes it.
- **One on its way to [YouTube](#recordings-on-youtube)** is deleted once it is there.
- **A recording still being made** is not old enough: its index is rewritten every minute.
- **One with no index** yet, or ever, is left to the bucket's rule.
- **A new limit** deletes nothing for 24 hours, so a wrong choice can be taken back.

Each deletion is logged as `vod: retention: delete <broadcast>/<recording>`, and each run ends
with how many there were.

The streamer is told before a recording goes, by either limit, so that they can
[download it](#downloading-a-recording) first:

- **In the dashboard**, the Recordings section starts with those that go within 7 days.
- **By email**, unless they turned that off or their address is not confirmed. The daily job
  writes when a recording goes within 5 days, and names every recording that goes within 12, up
  to 20 by title. `recording_stats.warned_at` marks those it named, so each is in one email only,
  and a channel that keeps recordings for 30 days gets one email a week at most. If the email
  cannot be sent, the marks are not saved and the job tries again in an hour.

| Endpoint | Body | Answers |
|---|---|---|
| `GET /api/channel/recording-retention` | | For the signed-in streamer's channel: `days`, `platform_days`, `warn` (whether emails are on), `recordings`, an object by recording ID of `at` (when it goes) and `highlighted` (set when highlights keep it past the limit), and `soon`, a list of those that go within 7 days, the first first, each with `id`, `title`, `started_at` and `at`; 401, 403 |
| `PUT /api/channel/recording-retention` | `days`: 7, 14 or 30; `warn`: true or false; one or both | The same, after saving; 400, 401, 403, 415 |

### Player keyboard shortcuts

The watch page's player takes single keys, so a viewer need not reach for the mouse. Pressing `?`
or choosing **Keyboard shortcuts** in the player's settings menu opens a dialog that lists them.
The keys are one table, [player-keys.ts](../web/src/player-keys.ts), which the key handler in
`PlayerFrame.tsx` reads too, so the list shows what the keys do.

| Key | Does | Where |
|---|---|---|
| `k` or Space | Plays or pauses | Always |
| `m` | Mutes or unmutes | Always |
| Up and down arrows | Volume up and down | Always |
| `j` or left arrow | Back 10 seconds | Recordings, and live streams that were rewound |
| `l` or right arrow | Forward 10 seconds | The same |
| `f` | Full screen | Always |
| `t` | Theater mode | Where the page has theater mode |
| `i` | Picture in picture | Where the browser has it |
| Alt+X | Makes a clip | When signed in (see Clips) |
| `?` | Opens the list | Always |

A key does nothing while the focus is in a text box, a select, a contenteditable element or a
dialog, or with Ctrl or Meta held. Shift does not matter, so `?` works on any layout that types
it. While the list is open the other keys wait. The dialog is inside the player's frame, so it
shows in full screen and in theater mode. Closing it, with Escape, the Close button or a click
outside it, puts the focus back where it was. In full screen the browser takes the first Escape to
leave full screen, so closing takes a second one or the Close button. The chat column has its own keys
([web/chat](../web/chat/README.md#keyboard-shortcuts)).

### Recording and clip posters

Both recording lists include `poster` for finished recordings, including old
recordings. Clip lists, clip details and clip search results include it too.
On Home, channel and category pages and in search results, cards show the duration over the
poster. If the poster is absent or fails to load, the duration stays on a 16:9 placeholder.
The URL ends in `/poster.jpg` under `/api/vods/{broadcast}/{recording}` or
`/api/clips/{id}`. Fetching it never adds a view.

On the first request, controld reads the smallest video rendition at least
360 pixels high, falling back to the source. It takes the first keyframe of
the segment containing second 10 (the first segment for shorter recordings)
or reads the clip’s first part with a byte range. Install `ffmpeg` on PATH.
At most two decoders run at once, each for up to ten seconds.

The 640-pixel-wide JPEG stays under `$STATE_DIRECTORY/posters` in
`recordings/{broadcast}/{recording}.jpg` or `clips/{id}.jpg`. Outside systemd,
the default state location for posters is the user cache under `switch-tv-control`.
The hourly clip sweep removes files older than 31 days. Requests regenerate
missing files. No bucket write access or backup is needed.

Unfinished recordings, hidden or removed clips and generation failures return
404 with `no-store`. Even moderators cannot fetch hidden posters. A public
cache may still serve an earlier response for up to an hour after a hide.

### Playlists

Open Playlists from Following, or choose Add to playlist on a clip.
Choose a title and visibility. A private playlist opens only for its
owner and invited editors. An unlisted playlist opens for anyone with its random link.
Public playlists also appear in the playlist index. To add a recording
moment, paste its watch link and enter start and end times in seconds.
A start time in the link is used if you leave Start blank. Opening the
moment on its own pauses playback at the end. Use Move up, Move down
or Remove to edit the order.

Choose **Play playlist** to watch in order. On a Hot, Top or New clips
tab, **Play feed** starts at the first clip on the current page and
continues onto later pages with the same filters. Use **Previous** and
**Next** to move through the queue. Turn off **Autoplay** to pause after
each clip or recording moment. The player skips missing items and stops
at the end of the queue.

Reloading the same page in the same tab restarts the current item,
even when signed out. The tab keeps one queue in session storage with
the source, ordered IDs, feed cursor, position and autoplay setting.
It checks access again before playing each item. **Close queue** clears
the saved queue. If the browser blocks storage, playback still works
until you leave the page.

- `GET /api/playlists` lists public playlists and those you own or edit.
  `GET /api/playlists/{list}` returns a list with its items in order.
  Both skip private data you cannot read. Hidden and deleted clips drop
  out of playback, and the next addition frees their slots.
- POST a `title` and `visibility` (`private`, `unlisted` or `public`) to
  `/api/playlists`. PATCH the same fields on `/api/playlists/{list}`
  to edit them or DELETE that URL to remove the playlist.
- POST a `clip_id` or a finished recording's `broadcast`, `recording`,
  `start_ms` and `end_ms` to `/api/playlists/{list}/items`. The server
  checks the recording duration and refuses a 501st item with 409.
  PATCH `/api/playlists/{list}/items/{item}` with `direction` set to
  `up` or `down`, or DELETE the item. Owners and editors can change items.
  Only the owner can rename, change visibility, manage editors or delete
  the playlist. Deleting the owner's account deletes the playlists and items.
- Enter an account name and choose Invite editor to grant access immediately.
  PUT `/api/playlists/{list}/editors/{name}` grants access by account ID
  after a case-insensitive lookup. DELETE the same URL to revoke it.
  Only the owner sees the editor list. A playlist allows ten editors.
  An eleventh gets 409. Repeating a grant leaves the count unchanged.
- A signed-in viewer with access can PUT `/api/playlists/{list}/like`
  to like the playlist once or DELETE to undo it. The response to GET
  includes the total `likes` and whether the viewer has `liked` it.

### Clip room submissions

Rooms start closed with manual approval. On the producer desk, choose
**Clip room**, select an approval mode and click **Open room**. Enter a
local end time to close automatically or leave it blank to stay open.
**Update room** changes an open window. **Close room** stops submissions
without clearing the queue.

The channel owner can also use chat.

- `!room open` opens until closed and keeps the last approval mode.
- `!room open 30m auto` opens for 30 minutes and approves new items
  immediately. Use a positive duration such as `90s`, `15m` or `1h30m`.
- `!room open manual` leaves new items pending until reviewed.
- `!room close` closes immediately.

Send `!clip <link>` in chat. Owners can change the word after the exclamation
mark in Account → Channel → Chat commands. The default is independent of the
custom reply prefix. `!points` and `!submit` are reserved. If the command is
`!room`, viewers can still send `!room <link>`.

Chat checks followers-only mode, minimum follow time and the raid-mode
account age requirement before forwarding commands. A submission that
reaches a closed room gets one closed reply and costs no cooldown or vote.
A message sent before the window opened cannot enter the queue later.

Owners can GET or PUT `/api/me/cliproom`. PUT requires `open` and accepts
`automatic` (omit to keep the current mode) and `ends_at` (a future RFC 3339
timestamp, or null for no deadline). Both return the effective settings.
The server checks expiry on each read and submission. The desk refreshes
every five seconds. New items copy the mode into `cliproom_items.approved`.
Existing items and duplicate votes keep their original approval state.

The Zaal bot accepts links to clips on the configured public origin and
recording links with a broadcast, recording ID and time in seconds (`t`).
YouTube watch, Shorts and youtu.be links share one canonical video URL.
Twitch clip pages and clips.twitch.tv links share one canonical clip URL.
The queue stores the link, kind and submitting account without fetching media.
Each viewer can submit once per 30 seconds per channel. A repeat link adds
one vote per account, even if all 200 places are taken. An invalid link
does not consume the cooldown. Replies follow the same moderation rules as
other Zaal bot messages.

### Review and play the clip queue

On the producer desk, **Pending** lists submissions for manual review.
**Approve** moves an item to **Approved** in submission order. **Reject**
removes it and its votes. Automatic submissions go straight to **Approved**.
Use **Move up** and **Move down** to swap adjacent approved items.
Click a button or tab to it and press Enter or Space.

**Play** selects one approved item and starts its player on this desk.
Playing another item leaves the previous one in the queue. **Skip** removes
an approved item and its votes, stopping its player if selected. The desk
keeps the current selection across reloads. Press **Play** again to load the
player after a reload. The browser may require a click to start audio.

**Reject** and **Skip** record the owner, channel, submitter, item ID,
canonical URL and time in the chat audit log. Admins can read the log in
the moderator console. Moderators can also see these actions in the
submitter’s history for that channel. If the audit write fails, the desk
request returns HTTP 503 and the item and its votes stay in the queue.

A chat ban or timeout removes that viewer’s pending items and their votes
in this channel, even when submissions are closed. Approved items and
other channels stay intact. The desk shows the change on its next refresh.
Controld consumes the same JetStream deletion records as chat history
and retries failed database writes while those records remain available.
It compares chat receive times so a delayed command cannot restore a
removed item and a repeated restriction cannot erase a later submission.

The desk shows the submitter and vote count while the server looks up
the title and length. When metadata is missing the desk shows the URL or
“Length unavailable”. The server caches display metadata in memory. It
reads Zaal clip metadata from PostgreSQL and recording lengths from the
source index. Zaal’s HLS player plays the clip range or seeks to the
recording link’s `t` in seconds. External playback opens a YouTube
privacy-enhanced frame or a Twitch clip frame with the desk hostname as
`parent`. Zaal never downloads or stores the external video.

Owners can GET `/api/me/cliproom/items` to read their queue or POST
`{"id":42,"action":"approve"}` to edit it. Pending items accept `approve`
and `reject`. Approved items accept `play`, `skip`, `up` and `down`.
Both methods return the ordered list with `approved` and `playing` flags.
A missing item or an action that no longer applies returns HTTP 409.
The desk refreshes every five seconds even after submissions close.

### Show the playing item in OBS

On the desk, choose **Pair clip room browser source**. In OBS, add
`/cliproom.html` on the same Zaal site as a browser source. While off air,
choose **Interact**, paste the single-use code within five minutes and
click **Pair**. Keep the code out of the URL. Sources in the same browser
profile share the pairing for that site.

**Play** shows the title and submitter on a transparent background.
If the provider has no title yet, the source shows “Title unavailable”
and retries. **Skip** on the selected item clears the source. The source
shows text only. Keep using the desk for playback.

The source sends its renewal credential as a bearer without cookies to
`GET /api/channel/cliproom/source`. The response is `null` or the selected
item’s `title` and `submitter`. A committed play or skip sends
`cliproom.changed` without item data on the paired channel. The source
reads the selection on load, on every connection and on that event.
It also checks every five seconds to recover missed changes.

### Clip tags

On a visible clip, its maker, the streamer and moderators can add or remove
up to five tags. The server checks the current channel grant on each edit.
Names use up to 40 characters. Spaces and punctuation become hyphens in
the lowercase slug, so "Big Win" and "big-win" select the same tag.

- Editors also see up to five optional suggestions from the category at
  creation, words in the clip title and frequent tags on visible clips
  from the same channel. Click a suggestion to attach it. Reading the
  suggestions saves nothing. Blocked and attached tags are omitted.
- `GET /api/clips/{id}/tags` returns the tags and `can_edit`. POST a JSON
  `name` there to attach a tag. DELETE `/api/clips/{id}/tags/{slug}`
  to remove it. A sixth tag or a blocked slug returns 409.
- Follow a tag to `/tag?tag=big-win`. The page reads the tag and
  admin flag from `GET /api/tags/{slug}?metadata=1` and loads clips from
  `GET /api/clips?tag={slug}`. The older `GET /api/tags/{slug}?offset=0`
  still returns groups of 20 clips, newest first.
  Hidden clips and clips whose recordings are gone stay out of the list.
- Admins can open Manage on the tag page. PATCH `/api/tags/{slug}` with
  `name` to rename the display label while keeping links stable, or
  `parent` to set a parent slug. An empty parent clears it. A parent
  cannot point back to the tag through its descendants.
- Send `merge_into` with another active slug to move the clips there
  without duplicating tags. Send `block` set to true to remove the tag
  from every clip. Both actions retire the original slug and clear
  references to it as a parent.

### Clips

On the watch page, signed-in viewers open **Create clip** from the player's **Clip** button
or with Alt+X. Live, the preview starts with the last 30 seconds selected. On a recording,
it starts at the playhead. Use the Start and End sliders to trim up to 60 seconds of available
video. Arrow keys move either handle by one second. Enter a title and choose **Save** to get a
link under the video. **Cancel** and Escape ask before discarding the draft.
Signed-out viewers see **Sign in to clip**. A viewer the streamer does not let clip has no
**Clip** button (see **Who can clip** below). Older `/vod.html` links open the same watch page.
Each clip gets its own page,
`/clips/…`, which anyone with the link can open. It plays in hls.js, or
in Safari's own player.

The page shows the channel, who clipped it, the date, the views and the clip's length (and category, when known). It links to the whole broadcast at the clip's start when the recording is still listed: `/watch/<channel>/recordings/<id>?t=<seconds>`, where `t` is the clip's `started_at` minus the recording's, and the watch page starts the recording there. Without the recording, the clip plays and the link is left out.

| Method and path | Body | Result |
|---|---|---|
| `POST /api/clips` | `broadcast`, `duration_ms` (1,000 to 60,000), and `recording` and `start_ms` (position in its playlist); or, for a live stream, no `recording`, `duration_ms` up to 60,000 and optionally `at_ms`; and optionally `title` (as for a rename: trimmed, at most 100 characters, no control characters; blank is no title) | 201 clip; 400 for a bad length or title, which makes no clip; 401 signed out; 403 when the streamer does not let this viewer clip, with the reason; 409 when a live stream is not being recorded; 429 after 5 clips, then one every 20 s per user |
| `GET /api/channels/{channel}/clip-access` | | `{"allowed": bool}` for the request's viewer, with `reason` when false. Signed out it is false only when clips are off |
| `GET /api/channel/clip-settings` | | the signed-in streamer's `enabled`, `who` (`everyone`, `followers` or `moderators`) and `follow_days`; 401 signed out; 403 without a channel |
| `PUT /api/channel/clip-settings` | the same three | the stored settings; 400 for another `who`, or `follow_days` outside 0 to 3650 |
| `GET /api/clips?channel=&category=&tag=&window=&sort=&limit=&cursor=` | | `{"clips": [...]}`, each as below; see **Clip lists** |
| `GET /api/clips/{id}` | | `id`, `broadcast`, `recording`, `by` (the viewer's display name), `started_at`, `duration_ms`, `created_at`, `playlist`, `page`, `views`, `category` (when known), `title` (once renamed), `can_rename` (true for the creator within 24 hours), `can_delete` (true for the creator and the channel's streamer); 410 when its recording was deleted, or when it was deleted (`this clip was deleted`). Counts one view |
| `PATCH /api/clips/{id}` | `title` (trimmed; 1 to 100 characters, no control characters) | the clip; 401 signed out; 403 for anyone but the creator, and for the creator more than 24 hours after making the clip; 400 for a bad title |
| `DELETE /api/clips/{id}` | | 204 for the viewer who made the clip and for the streamer of its channel (the account named like its broadcast, `alice` for `alice.hang`), at any time; 401 signed out; 403 for anyone else, moderators and admins included; 404 for an unknown clip and for one that reports hid from this viewer; 410 for one already deleted or gone |
| `GET /api/clips/{id}/index.m3u8` | | Multivariant playlist, as for a recording |
| `GET /api/clips/{id}/{rendition}/index.m3u8` | | Media playlist of byte ranges of the recording's segments |

- **Who can clip.** The streamer chooses on the dashboard (`/desk#channel`):
  clips off, or on for everyone signed in (the default), for followers, for
  followers of at least a number of days, or for moderators only. Off stops
  everyone, the streamer too. Otherwise the streamer and the channel's
  moderators can always clip. Turning clips off leaves clips already made as
  they are (migration `00014`).
- **Deleting a clip** sets its `deleted_at` and its `gone_at` (migration
  `00006`). Setting `gone_at` is what leaves it out of every clip list, of
  search and of new reports, because each of those already skips gone clips;
  `deleted_at` only makes its page, playlists and API answer 410 `this clip was
  deleted` instead of the answer for a clip whose recording is gone. The sweep
  deletes the row 30 days later, as for any gone clip; after that the link
  answers 404. A clip owns no stored media, so nothing in the bucket is deleted,
  and the recording is never touched. Moderators have no delete: reports hide a
  clip from lists and from everyone but its creator and staff (see Reports).
- **No media is copied or encoded.** A clip is a row in `clips` (migrations
  in `vod/migrations`) holding, for each rendition, the segments it plays and,
  at each end, a byte range of one segment (`EXT-X-BYTERANGE`). Its playlists
  point at the recording's own segments under `/api/vods`, so a clip costs no
  storage and no encoder, and is ready as soon as it is made. Copying would
  have needed a writable bucket key in controld and a second retention rule.
  The cost is that a clip lives only as long as its recording.
- **Where it cuts.** The recorder writes each segment as one `moof` and
  `mdat` pair per fragment; for the test pattern a video fragment is one 1 s
  group. controld reads the two end segments when the clip is made and cuts at
  fragment boundaries: the source video starts at the last sync sample at or
  before the asked start and ends at the end of the fragment that holds the
  asked end. Every other rendition is then cut to the source's stretch, so all
  tracks start at or before its first frame and end at or after its last. A
  clip can therefore run up to one group longer at each end than asked.
- **Live clips** come from the recording in progress and may cover up to the
  last 60 s, as a recording's clip may: the recorder stores every segment of
  the stream and only the bucket's lifecycle rule deletes them, so the last
  minute is always there. (The first version allowed 30 s, #131; nothing in the
  code needed that.) A stream that has run for less than the asked length gives
  a shorter clip, from its first frame, and one with under a second recorded is
  refused with 409. The stream's newest
  recording, whose newest source segment must be under 30 s old. Its
  `index.json` is rewritten only once a minute, so controld reads the metadata
  of each segment written since, as the recorder does when it restarts. The
  clip ends at `at_ms`, the capture time of the frame on the viewer's screen
  (the watch page sends the player's clock), at most a minute back; controld
  waits up to 15 s for the recorder to store that moment. Without `at_ms`, or a
  recording without a clock, it ends at the newest stored frame.
- **When the recording goes.** Recordings are deleted by the bucket's
  lifecycle rule (#127). A clip checks that its oldest objects, the first
  rendition's initialization segment and first segment, are still there when
  its page is opened, at most once an hour, and controld checks every clip not
  checked for a day, up to 1,000 an hour. A clip whose objects are gone is
  marked `gone_at` and answers 410 ("the broadcast this clip came from has been
  deleted"), which its page shows; its row is deleted 30 days later. A clip
  opened within the hour after its recording went fails to play instead.
- **Clip lists.** `GET /api/clips` needs no session. All parameters are
  optional: `channel` (a broadcast name such as `alice.hang`; repeat it for
  up to 100 channels), `category`
  (exact match on the category stored with the clip), `window` (`24h`, `7d`,
  `30d` or `all`, the default, by clip creation time), `tag` (active slug),
  `sort` and `limit` (1 to 100, default 20). New (`new` or the default
  `recent`) shows the newest first. Top (`top`) counts upvotes. Hot (`hot`)
  divides upvotes by the clip's age in hours plus two. Ties use the newest
  creation time and then the clip ID. `views` puts the most viewed first; a view
  counted between two pages can repeat or skip a clip. `mine=1` lists only the
  clips the viewer made, and needs a session. Browse and tag pages open on Hot.
  Channel Home shows the first four clips from that channel's all-time Top.
  For the next page, send the response's `next` as `cursor` with the same
  filters. This fixes the window and age calculation at the first request
  and excludes newer clips and votes. Removals take effect immediately.
  Older clients can still use `offset`. A bad value gets 400.
  Clips whose recording is gone (`gone_at`) or
  that are hidden (`hidden_at` set) are left out. `views` counts requests of
  `GET /api/clips/{id}`. `category` is the category the channel's streamer
  had set in [Channel info](#channel-info) when the clip was made, or null if
  none; changing the category later leaves old clips as they were. `hidden_at`
  is set by clip reports ([Reports](#reports)); a hidden clip is also left out
  of `GET /api/clips/{id}` and its playlists, which answer 404 unless the
  viewer made the clip or is a moderator or admin.
- **Managing clips.** The dashboard's **Clips** section
  (`/desk#clip-table`) lists the clips made on the streamer's channel and the
  ones the streamer made, by time range, sorted by date or views. Selected
  clips are deleted together after a confirmation, one `DELETE` each.
- **Votes and favourites.** On a visible clip, sign in and choose Vote up or
  Favourite. Following links to your favourites at `/clips?favourites`.
  `GET /api/clips?favourites=1` lists only your saved clips with the usual
  filters and pagination. It requires a session. The clip detail includes
  `reactions` with the public vote count and your own choices. Use
  `PUT /api/clips/{id}/vote` or `PUT /api/clips/{id}/favourite` to set a
  choice and DELETE to undo it. Repeating a request has no additional effect.
  Hidden and gone clips refuse both actions. Removing an account or clip
  deletes its reactions.
- Clips are deleted with the account that made them. Nothing yet lets a viewer
  delete one clip.

**Not checked:** Safari, as for past broadcasts. Byte-range fMP4 segments are
standard HLS (version 4 and later), but no Safari has played a clip.

controld reads the bucket with the recorder's variables
([services/recorder](../services/recorder/README.md#run)): `RECORD_S3_ENDPOINT`,
`RECORD_S3_BUCKET`, `RECORD_S3_REGION`, `RECORD_PREFIX`, `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY`. It only reads, so give it an R2 API token with
read-only access to the bucket rather than the recorder's.

**Not checked:** playback in Safari, on macOS or iOS. hls.js runs where Media
Source Extensions exist, which includes desktop Safari; only an iPhone without
them uses the native player and `getStartDate()`. The recordings carry H.264 as
`avc3` (parameter sets in the stream), and whether Safari accepts that in
fragmented MP4 HLS is unknown. No request has gone to R2: the tests use Garage.

### Markers

While live, the streamer and the channel's moderators (and site moderators)
mark moments from the desk. A marker is a chapter of the recording, beside those
made when a deck item opens (`vod_chapters`, with `marker` set): controld finds
its place from the recording's capture clock, and drops it if that moment was
never recorded.

| Method and path | Body | Result |
|---|---|---|
| `GET /api/channel/markers?channel=alice` | | `live`, and `markers` (`at`, `description`) of the stream under way, oldest first; 401, 403 or 404 |
| `POST /api/channel/markers` | `channel` and `description`, both optional | 201 the marker; 400, 401, 403, 404, 409 when not live, or 429 past 100 markers in one stream |

Without `channel` it is the caller's own. A description is one line of up to 140
characters; an empty one is stored as `Marker`. "This stream" starts when the
directory first saw it, so restarting controld during a stream empties the
desk's list; the recording keeps the chapters.

## Emotes

A channel's emotes are images its streamer uploads, each with a code; chat
shows the image where the code is typed as a word in that channel. `control/emote`
keeps the images in a bucket and their codes in Postgres (`emotes`, one row per
emote). The Chat section of the producer desk lists, adds and removes them.

| Method and path | Body | Result |
|---|---|---|
| `GET /api/channels/{channel}/emotes` | | `emotes`: `code`, `url`, `width`, `height`, oldest first, with an `ETag` (304 for `If-None-Match` while unchanged); 404 for a channel that does not exist; needs no session |
| `POST /api/channels/{channel}/emotes` | `code`, `image` (the file, base64) | 201 emote; 400, 401, 403, 404, 409, 413, 415, 429 or 503 |
| `DELETE /api/channels/{channel}/emotes/{code}` | | 204; 404 for an unknown code |
| `GET /api/emotes/{channel}/{file}` | | The image; needs no session. This is the emote's `url` |

`{channel}` is the streamer's display name in lower case, as in `<channel>.hang`.
A channel exists while its account has the streamer or admin role.

- **Who may change them:** the channel's own streamer, and any admin. Anyone
  else gets 403, and a request without a session 401. Uploads and deletions
  share a limit of 10 at once and then one every 6 s per user.
- **Images** are PNG, GIF (animated too) or WebP, at most 256 KB and 512 by 512
  pixels. controld decides the format from the bytes with Go's
  `image.DecodeConfig` (PNG and GIF from the standard library, WebP from
  `golang.org/x/image/webp`), never from the file name or the type the browser
  sent, and refuses anything else with 415. A file over 256 KB gets 413, and
  larger sides 400. Only the header is decoded, so a file whose header is
  valid but whose pixels are damaged is stored and shows as a broken image.
- **Codes** are 2 to 25 ASCII letters and digits, unique per channel whatever
  their case (`Kappa` and `kappa` cannot both exist; 409). Deleting takes the
  exact code.
- **At most 50** emotes per channel; the 51st gets 409. Uploads to one channel
  take turns under a Postgres advisory lock, so two at once cannot pass 50.
- **Storage:** the image is the object `emotes/<channel>/<code>-<hash>.<ext>`,
  where `<hash>` is the first 16 hex digits of its SHA-256 and `<ext>` is `png`,
  `gif` or `webp` from the decoded format. The object is written before the row
  and deleted if the row cannot be stored; deleting an emote deletes its row,
  then its object. A failed object delete is logged; the object is then
  unreachable, because images are served only while their row exists.
- **Serving:** `GET /api/emotes/…` checks that the emote exists, then sends the
  object with the `Content-Type` found at upload (never the bucket's), and
  `Cache-Control: public, max-age=31536000, immutable`: a new image gets a new
  file name, so a URL never changes what it shows. It also sends
  `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src
  'none'; sandbox`, so an image opened on its own can run nothing.
- Deleting an account deletes its emote rows but leaves their objects in the
  bucket.

The bucket is set with `EMOTE_S3_*` (see [Configuration](#configuration)).
Without `EMOTE_S3_ENDPOINT`, lists still answer and uploads and images answer
503. Do not use the recordings bucket in production: its lifecycle rule deletes
every object after 30 days (#127), and controld's key for it should only read.
On the production server the emotes are in the private R2 bucket `zaal-emotes`, set in
`/etc/switch-tv/control/emote.env` (root, 600), which `switch-tv-control.service`
loads if it exists and `install.sh` leaves alone. Its key is an R2 token of its
own with Object Read & Write on the account's buckets (the owner's choice), so it
cannot create, delete or list buckets. The e2e stack (`web/e2e/emotes.spec.ts`)
uses its Garage store.

## Channel info

What a streamer says about their stream and channel, in `control/channel`
(Postgres table `channel_info`, one row per channel, made on the first save).
The Channel section of the producer desk edits it. The producer desk's **Stream
details** edits the stream's part (title, category, tags, language and the mature
flag) and sends the rest back as stored. The watch page shows it in the channel's
row and an About section under the video, offline too, and asks again every
minute; the directory lists the stream's part while the channel is live.

| Method and path | Body | Result |
|---|---|---|
| `GET /api/channels/{channel}/info` | | the info plus `followers`, the number of accounts following this channel, including zero. Every field is present and empty when unset; 404 for a channel that does not exist; needs no session |
| `PUT /api/channels/{channel}/info` | the info | 200 the info as stored; 400, 401, 403, 404, 415 or 429 |
| `PUT /api/channels/{channel}/avatar` | the image file itself, as the raw body | 200 `{"avatar_url": …}`; 400, 401, 403, 404, 413, 415, 429 or 503 |
| `DELETE /api/channels/{channel}/avatar` | | 204, also when there is no avatar; 401, 403, 404 or 429 |
| `GET /api/avatars/{channel}/{file}` | | The avatar's image; needs no session. This is the `avatar_url` |
| `PUT` and `DELETE /api/channels/{channel}/banner` | as for the avatar | 200 `{"banner_url": …}`, or 204; see [Banner and accent colour](#banner-and-accent-colour) |
| `GET /api/banners/{channel}/{file}` | | The banner's image; needs no session. This is the `banner_url` |
| `GET /api/channels/{channel}/featured` | | `featured` (`{"type", "id", "item"}` or null) and `suggested` (`name`, `broadcast`, `avatar_url`); needs no session. See [Featured item and suggested channels](#featured-item-and-suggested-channels) |
| `PUT /api/channels/{channel}/featured` | `{"featured": {"type", "id"} or null, "suggested": [names]}` | 200 as for `GET`; 400, 401, 403, 404, 415, 429 or 503 |

`{channel}` is as for [emotes](#emotes). A save that changes the title,
category, tags or mature flag writes one `channel_info` entry to the chat audit
log, with the account that saved and each old and new value. If the log cannot be
written, the save still stands and controld logs the failure, so a title change
during a show never waits on chat. Without a chat service (no
`CHAT_TOKEN_SECRET`) nothing is recorded. Grants and removals of channel
moderators and deck helpers go to the same log. Saving replaces every field. The
channel's own streamer and any admin may save, 10 times at once and then once
every 3 s per user. The server trims spaces and checks:

| Field | Rule |
|---|---|
| `title` | up to 140 characters, one line |
| `category` | up to 50 characters, one line; free text for now |
| `tags` | up to 10, each 1 to 25 letters or digits with no spaces; repeats (in any case) are dropped |
| `language` | an ISO 639 code in lower case (`en`), or empty |
| `mature` | `true` when the streamer marks the stream for adults |
| `avatar_url` | not saved: a value sent is ignored; see [Channel avatar](#channel-avatar) |
| `about` | up to 1,000 characters, line breaks allowed |
| `rules` | the chat rules: up to 500 characters, line breaks allowed |
| `accent` | the channel page's highlight colour, `#rrggbb` (stored in lower case), or empty for Zaal's own |
| `banner_url` | not saved: a value sent is ignored; see [Banner and accent colour](#banner-and-accent-colour) |
| `links` | up to 5 of `label` (up to 40 characters; the URL when empty) and `url` (`https://` or `http://`) |
| `panels` | up to 10 of `title` (up to 40), `text` (up to 1,000, line breaks allowed), `image_url` (`https://`) and `link_url` (`https://` or `http://`); a panel needs a title, text or an image |

`rules_version` is in every answer and is set by the server. It is 0 while the
channel has never had rules, and goes up by one on each save that changes the
text of `rules` (including saves that remove it or write it back). A value sent
in a save is ignored. The chat panel keys on it: a viewer who agreed to one
version is asked again when the version changes
([chat rules](../web/chat/README.md#chat-rules)). The columns are `rules` and
`rules_version` of `channel_info` (migration 00002); a deploy needs the new
controld binary, which applies it at start.

URLs are at most 500 characters and may not carry a user name or password.
Panel images must be `https://` because the site is, and browsers block plain
HTTP images on it. controld does not fetch or proxy them: the browser loads
them from the streamer's host, without a referrer. Text is shown as plain text,
never as HTML, and links open in a new tab with `rel="noopener noreferrer
nofollow ugc"`.

### Banner and accent colour

A banner is uploaded and removed like the [avatar](#channel-avatar): the same
people, limit, file types, 2 MB and 4,096-pixel ceiling, storage and serving
rules, at `banners/<channel>/<hash>.jpg` with its name in
`channel_info.banner_file`. It must be at least 1,200 pixels wide. controld keeps
the whole image, turned upright, scales it down to at most 1,920 pixels wide,
fills any transparency with a dark surround and saves it as JPEG. The channel
page crops it from the middle to a 140-pixel-high strip. Without one the page
shows its gradient.

`accent` is saved with the rest of the info (migration 00006). The server keeps
the colour as chosen and checks only its form. Contrast is the web app's job,
because each theme has its own background (`web/src/accent.ts`): for light, dark
and violet it mixes the colour toward black (light) or white (the others) until
it is at least 4.5:1 against both of the theme's surfaces, WCAG 2 AA for text. So
any colour may be picked and every theme stays readable. The shade replaces
Zaal's mint on the channel page (banner gradient, tab underline, sort chips,
filled buttons and links); the focus ring and every other page keep Zaal's.

### Featured item and suggested channels

The streamer (or an admin) picks one thing to show first on the channel page's
home tab: a `playlist` the channel's account owns that is not private, a `clip`
of the channel or one of its finished `recording`s. They may also list up to five
other channels, shown at the foot of the tab. Both are saved from the Channel
section of the desk, apart from the info form, and replace what was saved before.

`GET` asks control/vod whether the chosen item can still be shown. When it was
deleted, hidden, made private or removed by retention, the choice is cleared; if
vod cannot tell (the bucket is unreachable), the answer has no `featured` but the
choice is kept. `item` is the clip as `GET /api/clips` lists it, `{id, title,
items}` for a playlist, or the recording's title and category. A suggested
account that is deleted or stops streaming drops out. The columns are
`featured_kind`, `featured_id` and `suggested` of `channel_info` (migration
00007).

### Channel avatar

A streamer uploads a JPEG, PNG or WebP file of at most 2 MB, or removes it, on
the Channel section of the producer desk. The avatar is the `avatar_url` of the
channel info. controld keeps it in the emote bucket and serves it from the
site's own address, so a viewer's browser never asks a host the streamer chose.

- **Who may change it:** the channel's own streamer and any admin, as for the
  info; others get 403 and a request without a session 401. Uploads and removals
  share a limit of 10 at once and then one every 6 s per user. A removal works
  without the bucket; an upload answers 503 without it.
- **The file** is the whole request body. controld reads at most 2 MB (413
  beyond that, and the web app refuses such a file before sending it), then
  decides the type from the bytes with `image.DecodeConfig`, never from the file
  name or `Content-Type`: JPEG, PNG and WebP are taken, anything else (GIF and
  SVG included) gets 415. It reads the size from the header before decoding and
  refuses an image over 4,096 by 4,096 pixels with 400, so a small file cannot
  turn into a huge bitmap. At most 4 images are decoded at a time. A file whose
  header is fine but whose pixels cannot be read, such as an animated WebP,
  which Go cannot decode, gets 400. An animated PNG keeps its first frame.
- **The image** is the largest centred square of the picture, scaled down with
  Catmull-Rom to at most 300 by 300 pixels; a smaller one is cropped and not
  scaled up. An image with transparency is stored as PNG, which keeps it. Any
  other is stored as JPEG at quality 88, which is much smaller for a photo. Go
  cannot write WebP. Metadata such as EXIF, including the orientation tag, is
  dropped: a phone photo that depends on that tag is stored as its pixels are,
  and may come out sideways.
- **Storage:** the object is `avatars/<channel>/<hash>.<jpg|png>`, where
  `<hash>` is the first 16 hex digits of the SHA-256 of the stored image, and
  its name is in `channel_info.avatar_file` (migration 00003). Every different
  image has a new name, so a cached avatar is never stale. An upload takes
  turns with other changes to the channel's avatar under a Postgres advisory
  lock, writes the object, saves the name and then deletes the old object. The
  same image uploaded again keeps its object. A failed object delete is logged;
  the object is then unreachable, because avatars are served only while the
  channel names them.
- **Serving:** `GET /api/avatars/…` checks that the channel names the file,
  then sends the object with the media type of its extension and `Cache-Control:
  public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff` and
  `Content-Security-Policy: default-src 'none'; sandbox`.
- **Pasted URLs:** before uploads, a streamer pasted an image URL, kept in the
  `avatar_url` column. It is read as before, and `GET …/info` still returns it,
  until an upload replaces it; the web app shows it with the same image. Nothing
  writes the column now: a save of the info ignores an `avatar_url` it is sent
  (it does not answer 400, because the web app sends back what it read), and the
  answer carries the avatar the channel has. An upload or a removal clears the
  pasted URL as well. Old URLs are not migrated or fetched.
- **In lists:** each channel in `GET /api/directory`, `GET /api/follows` and the
  `channels` and `live` of `GET /api/search` carries `avatar_url`: the uploaded
  file's `/api/avatars/…` path, else the pasted URL, else an empty string. One
  function, `channel.AvatarURL`, makes it for the lists and for `GET …/info`.
  The lists read it with what they already load: the directory in the query for
  the stream's info, the follow list and search in their own channel query, so
  no list asks the database once per channel. `/api/follows` carries it for an
  offline channel too. The web app shows it in `web/src/components/Avatar.tsx`,
  which falls back to the channel's initial when `avatar_url` is empty or the
  image does not load.
- Deleting an account deletes its channel row but leaves its avatar object in
  the bucket.

The bucket and its `EMOTE_S3_*` settings are the emotes' (see
[Emotes](#emotes)).

A clip keeps the category set when it was made ([Clips](#clips)). Not here yet
(#230): a fixed list of categories, the category a recording was made in, and
anything that acts on `mature`.

## Follows

The channels a signed-in viewer follows, in `control/follow` (Postgres table
`follows`, one row per viewer and channel). The web app asks `GET /api/follows`
once for all the Follow buttons on a page (`web/src/follow-store.ts`), never one
request per card. `/following.html` has four tabs, kept in the address as `?tab=`: Overview
(no `tab`, and any value that is not listed) lists the live channels with their category and
viewers, then the offline ones with `last_live_at`; Live lists only the live ones; Videos lists
recent recordings and clips of the followed channels (see [Following videos](#following-videos));
Channels shows a tile for each followed channel, the live ones first, then by name. Signed out,
every tab asks the viewer to sign in. The sidebar lists the same channels under Followed channels: up to 10 live ones,
most watched first, then Show more adds 10 rows at a time, the offline channels last
by name, dimmed and marked Offline, and Show less goes back. Collapsed, it keeps the
avatars of up to 10 live channels. It shows the live channels from `GET /api/directory`
when signed out. Hovering or focusing a channel row, expanded or collapsed, shows a card
beside it with the channel, its category, its title (two lines at most) and a live dot
with the viewers, or Offline. The data is what the sidebar already loads: `title`,
`category` and `viewers` from `/api/follows` or `/api/directory`, so a hover asks for
nothing. The card shows after the pointer rests 300 ms, at once on keyboard focus, and
closes on Escape with the focus kept on the row. The row has no `title` tooltip.
The top bar stays at the top of the window while a page scrolls, and its Following link opens
`/following.html`. The bell in the top bar lists the live sessions of the followed channels, one
notification for each channel and `started_at`, and counts those the viewer has not
opened. The server stores no notifications: the web app derives them from this list
and keeps which are read in the browser (`web/src/notifications.ts`), so read marks
do not follow the viewer to another device, and a session that ended before the page
was opened is not listed. A streamer's bell also has a **My channel** tab, whose
entries and read mark the server keeps (see
[channel events](#channel-events-for-the-desk-and-browser-sources)).

| Method and path | Result |
|---|---|
| `GET /api/follows` | 200 `channels`, the viewer's followed channels; 401 |
| `PUT /api/channels/{channel}/follow` | optional body `{"notify": true or false}`; 204, also when already followed; 400 for another body, 401, 403 from another site, 404 for a channel that does not exist, 409 at the limit, 415 for a body that is not JSON, 429 |
| `DELETE /api/channels/{channel}/follow` | 204, also when not followed; 401, 403 from another site, 429 |
| `GET /api/following/videos` | 200 `videos`, the newest recordings and clips of the viewer's followed channels; 401 signed out; 429; 503 without a recording store |

`{channel}` is as for [emotes](#emotes): `alice` for `alice.hang`. Unfollowing
takes no body. Following takes none to follow with notifications on; `{"notify": false}`
follows with them off, and sets `notify` on a follow that exists (so `PUT` is also how
the viewer chooses). A `PUT` with no `notify` leaves a follow's choice as it is.

Each of `channels` has `name`, `broadcast`, `live`, `viewers`, `started_at`,
`last_live_at`, `notify` and the stream's `title`, `category`, `tags`, `language` and
`mature`. Live channels come first, the most watched first, then offline ones,
the most recently live first. The list is the whole of it, so a page learns which
of many channels the viewer follows from this one request.

- **Live** is the [directory](#directory-and-viewer-counts)'s shared reading, with
  its `viewers`, `started_at` and stream info; offline channels have 0, null and
  empty values. `started_at` marks a live session, but a restart of controld
  moves it. If the relay cannot be asked, the list still answers, with none live.
- **`last_live_at`** (offline channels only) is when the channel's newest
  recording in `recording_stats` began. A recording gets its row there when a
  list or a play first sees it, which the watch page does for a live stream (see
  [Past broadcasts](#past-broadcasts)). So it is null for a channel with no
  recorder, and can be older than the last stream if nobody has watched or listed
  that one.
- **`notify`** is the viewer's choice, per channel, whether the bell announces
  this channel going live: on for a new follow, kept until unfollowed. The web app
  leaves a channel with `notify` off out of the bell altogether. There is no
  "personalized only" choice (#229).
- **Limits:** 500 follows per account; 30 follows or unfollows at once, then one
  every 2 s, per user, in memory.
- A follow is deleted with either account. A channel that loses the streamer or
  admin role leaves the list and comes back with the role.

### Following videos

`GET /api/following/videos` backs the Videos tab. It is in `control/vod`, because it reads
recordings and clips. It needs a session and takes no parameters. It answers `{"videos": [...]}`:
at most 48 of the newest finished recordings and visible clips of the channels the viewer follows
(streamers and admins), mixed and sorted newest first by `at`. Each video has:

- `kind`: `recording` or `clip`.
- `id`: the recording's name, or the clip's ID.
- `broadcast` and `channel`: the stream, and its streamer's display name.
- `title`: what the channel said when the recording was first listed, or what the clip's
  creator named it. Empty when none was set; the web app then writes "Clip by *name*" or
  "Broadcast of *date*".
- `category`, left out when unknown, and `by`, the display name of a clip's creator.
- `at`: the sort key. For a recording, the capture time of its first frame, or the time in its
  name when it has no clock; for a clip, when it was made. A clip therefore sorts above its
  own recording.
- `duration_ms` and `views`.
- `page`: where it plays, `/watch/<channel>/recordings/<id>` or `/clips/…`.

Recordings come from `recording_stats`, as `last_live_at` does, so a recording nobody has listed
or played is not here yet; the bucket is read only for the index of each recording shown, to
check that it is finished and to time it. A recording still in progress, one that is gone from
the bucket and a clip that is gone, deleted or hidden by a report are left out. Recordings are
read per channel, its 48 newest, so a channel with many does not crowd the others out; clips come
from one query. The route is limited per viewer like the other recording lists (30 at once, then
one a second).

## Reports

A signed-in viewer reports a channel or a past broadcast from the "more" menu on
the watch page, a clip from the "more" menu on its page, and a chat message or a
chatter from the chat column ([below](#chat-reports)). `control/report` keeps the
reports in Postgres (`reports`, one row each) and the moderator console lists the
open ones: who reported, what, the reason, the note and when.

| Method and path | Body | Result |
|---|---|---|
| `POST /api/reports` | `target_type`, `target_id`, `reason`, `note` (optional), `chat` (for a chat message) | 202 `{"status":"received"}`; 400, 401, 404 or 429 |
| `GET /api/reports` | | `reports`: `id`, `reporter`, `target_type`, `target_id`, `reason`, `note`, `created_at`, and `chat` for a chat report; newest first, at most 200 open ones; 401 or 403 |

- **Targets:** `channel` with the channel's lower-case name, or `broadcast` with
  `<stream>/<recording>`, such as `alice.hang/20260101T120000Z`, or `clip` with the
  clip's id, or `chat_message` or `chat_user` ([below](#chat-reports)). A channel or a clip must exist (a clip whose recording is gone does
  not); a recording is only checked for its shape. The table keeps a type and an
  id, so another kind of target adds a case in `checkTarget` with no change to
  the table.
- **Hiding clips:** when a clip has open reports from 3 different viewers
  (`HideThreshold`), the report that makes the third sets `clips.hidden_at`.
  The clip leaves every list and its page answers 404, as do its playlists,
  except for the viewer who made it and moderators and admins, who still open
  it. Nothing shows it again yet: reports stay open, and clearing `hidden_at`
  is a manual step until a review action exists. The reporter's answer does not
  change.
- **Reasons:** `spam`, `harassment`, `hate`, `sexual`, `violence`, `self_harm`,
  `other`. The note is at most 500 characters.
- **Answer:** the same 202 whatever becomes of the report, so the page can only
  thank the viewer. A second report of the same target by the same user while
  the first is open is accepted and dropped.
- **Limit:** 5 reports at once and then one every 2 minutes per user, in memory.
- **Migrations:** `report/migrations/00001_reports.sql` (clip reports need no new one; `clips.hidden_at` is from `vod/migrations/00002_clip_lists.sql`) and `00002_chat_reports.sql`
  (the `chat` column), run by controld at start with its own version table
  (`report_db_version`), after the account tables.

### Chat reports

A viewer reports a message from the flag button on its row or from the user's card,
and a chatter from the card's Report user. Chat history is kept for 24 hours, so the
report keeps what the viewer saw. controld does not import the chat service and
cannot look a message up; it stores what the browser sends, so a moderator reads
the report as the reporter's account of the message.

- **`chat_message`:** `target_id` is `<channel>/<message id>`, such as
  `alice.hang/<id>`, where the channel is the stream's name. `chat` is required:
  `user_id` (the sender's account), `text` (1 to 500 characters) and `sent_at_ms`
  (when the chat service received the message, in Unix milliseconds).
- **`chat_user`:** `target_id` is `<channel>/<account id>`; no `chat` object.
- **What is kept:** in `reports.chat` (JSON), the channel, the sender's account and
  name, and for a message its text and `sent_at`. The name is read from the
  account, not from the request. The list returns it as `chat`.
- **Refused:** 400 for a report of your own account or message, a malformed id or
  a missing or too long text; 404 when the account does not exist.
- **Console:** the list names the sender and channel, shows the text and time of a
  message, and links to the channel's watch page.
- **Viewers:** a guest is asked to sign in. The buttons are left off your own
  messages and card. The same reasons, note, 202 answer and limits as above apply,
  and a second report of the same message or chatter while the first is open is
  dropped.

## Link previews

When a signed-in viewer hovers a link in chat, the web app asks for a preview of the
page. `control/preview` fetches the page and answers with what it says about itself.
The viewer's browser contacts only controld, so a link cannot collect the addresses of
the people who hover it.

| Method and path | Result |
|---|---|
| `GET /api/preview?url=` | 200 `site` (the host, after redirects) and, when the page has them, `title`, `description` and `image` (a JPEG of at most 480 pixels a side, as a data URL); 400 for an address that is not `http` or `https`, 401, 404 when there is no preview, 429 |

**What it may reach.** Viewers choose the address, so it must not become a way into the
network controld runs in (SSRF). `newClient` is the only thing that fetches, and it
checks each connection as the socket connects, with the IP address the name resolved
to. A redirect, or a name that resolves to something else the second time, is therefore
checked like any other. It allows:

- IPv4 only. An IPv6 address may carry a private IPv4 one, or be a LAN machine's own
  global one.
- Public addresses only: nothing in IANA's special-purpose ranges (loopback, private,
  link-local and the rest), where 100.64.0.0/10 is also the tailnet.
- Ports 80 and 443 only, and at most 5 redirects. No proxy, cookies or credentials.

The 404 never says why, so the endpoint cannot be used to probe what controld can reach.
Two things it does not prevent:

- A site that a viewer links to sees the server's outgoing IP address.
- A public address that leads back to this network, such as the router's own, counts as
  public. Anything the router answers there on port 80 or 443 could be read.

**Limits.** Each response is cut off at 1 MB, after decompression, and a page and its
image get 5 seconds together, with 16 fetches at once. An image is decoded and drawn
again, so nothing the site sent reaches a browser; one over 12 megapixels is left out,
and one image is decoded at a time. Each user gets 30 previews at once, then one every
2 seconds. Up to 500 previews are kept in memory for an hour, and a link without one is
not tried again for 5 minutes.

The title, description and image come from the page's Open Graph tags, or else from its
Twitter tags, `<title>` and `<meta name="description">`.

## Page cards

Most sites and chat apps that show a card for a link read only the page's first response. `card/`
serves the web app's entry page with the tags for that card: title, description, canonical
address, Open Graph and Twitter. The web front sends it four kinds of address, after `/card`
([deploy/tv](../deploy/tv/README.md#link-previews)):

| `GET /card…` | Card | Picture |
|---|---|---|
| `/@{channel}` | Name and the start of the about text | The uploaded avatar |
| `/watch/{channel}` | While live, the stream's title and category; otherwise the name | The [live still](#live-directory-stills) |
| `/watch/{channel}/recordings/{id}` | The recording's title, date and category | Its poster |
| `/clips/{id}` | The clip's title, length, maker and category | Its poster |

Without a picture, the card has the site's own, `/assets/og.png`.

- **Public only.** A card has what a signed-out visitor sees. Anything else (no such channel,
  recording or clip, or one that was deleted or that reports hid) gets the entry byte for byte
  as it was built, so the answer does not say which. A recording that nobody has listed or
  played yet counts as missing: the bucket is never asked about an invented address.
- **Mature channels** get no picture, the avatar included. The title and category stay, because
  the watch page shows them before its warning.
- **Addresses** start with `PUBLIC_URL`; the request's host and forwarding headers are not read.
  Of the query only `t` is kept, for a recording, when it is whole seconds.
- **Caching.** `Cache-Control: no-cache` with an `ETag` of the whole page, as the front's static
  entry has. The page is the same for everyone and cookies are not read.
- **Limits.** A card takes at most 800 ms and 8 are made at once; beyond that, or on an error, the
  answer is 503 and the front serves the plain entry. Cards do not count as views.

The tags go between `<!-- card -->` and `<!-- /card -->` in `web/index.html`, in place of the
general ones. The file is read on every request. A still is served for about a minute, so an app
that fetches the picture much later than the page shows none.

## Configuration

| Variable | Meaning | Default |
|---|---|---|
| `DATABASE_URL` | Postgres connection URL; migrations run at start | required |
| `PUBLIC_URL` | The web app's origin, for email links, passkeys and [page cards](#page-cards) | `http://localhost:5180` |
| `WEB_ENTRY` | The built web app's `index.html`, for [page cards](#page-cards) | no page cards |
| `CONTROL_ADDR` | Listen address | `127.0.0.1:4484` |
| `INTERNAL_ADDR` | Listen address of the internal API, for the ingest gateway, the Stage mixer and the chat service | `127.0.0.1:4485` |
| `DIRECTORY_RELAY_URL` | The relay's HTTP listener, which the directory reads live broadcasts from | `http://127.0.0.1:4480` |
| `VIEWER_HEARTBEAT` | How often players report that they are watching; a Go duration of 1s or more | `30s` |
| `SESSION_TTL` | Session lifetime, a Go duration | `336h` |
| `CHAT_TOKEN_SECRET` | Signs chat tokens; at least 32 bytes, shared with the chat gateways | no chat tokens (`make control` makes one) |
| `CHAT_GATEWAYS_CONFIG` | File that lists the [chat gateways on other servers](#chat) | none, so chat stays on the gateways at home |
| `CHAT_REMOTE_KEY` | File with the Ed25519 private key that signs tokens for them; required with `CHAT_GATEWAYS_CONFIG` | none |
| `TWO_FACTOR_KEY` | Seals authenticator-app secrets and links to YouTube: 32 bytes as 64 hex characters, such as `od -An -tx1 -N32 /dev/urandom \| tr -d ' \n'`. Changing it makes enrolled authenticator apps stop working (backup codes still do), and streamers link YouTube again | two-factor cannot be turned on |
| `TRUST_PROXY` | Rate-limit by the last `X-Forwarded-For` entry, and take a viewer's [region](#several-relays) from `CF-IPCountry`; set only behind a proxy that appends the first and sets the second | `false` |
| `ADDRESS_PROXY_PEER` | Exact immediate HTTP peer IP | unset |
| `ADDRESS_PROXY_TOKEN` | Independent random 32-byte secret in hex for the verified front | unset |
| `ADDRESS_EXCLUDE_CIDRS` | Required comma-separated CDN, proxy and relay networks, both families | unset |
| `ADDRESS_RECORD` | Set to `true` only after review to store [chat observations](#private-address-matching) | `false` |
| `EVASION_REVIEW` | Enable [private ban review](#private-ban-review) after owner review. Requires chat and address recording. | `false` |
| `ADDRESS_MATCH_KEY` | Separate random 32-byte HMAC key in hex, required for recording | unset |
| `SIGNUP_PAUSE_FILE` | Pause registration if this path exists or cannot be checked. An empty setting leaves registration open. | |
| `BREVO_API_KEY` | Sends email through Brevo's transactional API | |
| `MAIL_FROM`, `MAIL_FROM_NAME` | Sender; must be verified in Brevo | `info@subcult.tv`, `Zaal` |
| `BREVO_BASE_URL` | Brevo API root | `https://api.brevo.com/v3` |
| `MAIL_DIR` | Writes emails to files instead; for development | |
| `RELAY_SIGNING_KEY` | The relay's private signing key (`moq auth generate --algorithm EdDSA`), for viewers' tokens and those of streamers who [go live from the browser](#going-live-from-the-browser) | |
| `RELAY_URL` | The relay URL handed to viewers, without relays in `DELIVERY_CONFIG`, and always to streamers who go live from the browser | `http://127.0.0.1:4480` |
| `DELIVERY_CONFIG` | JSON file of [several relays](#several-relays) and [several CDNs](#several-cdns) to pick from | every viewer gets `RELAY_URL` and `HLS_URL` |
| `RELAY_TOKEN_TTL` | Lifetime of those tokens, a Go duration up to `10m` | `5m` |
| `HLS_URL` | LL-HLS playlist URL, without CDNs in `DELIVERY_CONFIG`, with `{broadcast}` for the broadcast name and, with a key, `{token}` before it | |
| `HLS_SIGNING_KEY` | Private key that signs [LL-HLS URLs](#ll-hls-urls) | unsigned URLs |
| `HLS_TOKEN_TTL` | How long a signed LL-HLS URL works, a Go duration from `5m` to `24h` | `1h` |
| `QOE_RETENTION` | How long player QoE events are kept, a Go duration of 1h or more | `336h` |
| `LIVEKIT_URL` | The LiveKit signalling URL handed to browsers, `ws://` or `wss://` | |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | LiveKit's API key and secret (at least 32 bytes), for Stage join tokens | no Stage (`make control` uses the local ones) |
| `INGEST_HOST` | The address streaming software connects to, a host name or IP address with no scheme or port; the Channel section of the producer desk shows it with each streamer's ports | no addresses |
| `INGEST_STREAMS` | The streamers' ports, the list [ingest.sh](../services/ingest/README.md#several-streams) takes: `<name>.hang:<srt>:<whip>[:<rtmp>[:<mix>]]`, space-separated. controld refuses to start on a bad list. Only these streamers can go live from the browser | no slots |
| `STAGE_FRONT_ROW_SEATS` | Front-row seats per stream; 0 turns the front row off | `5` |
| `RECORD_S3_ENDPOINT`, `RECORD_S3_BUCKET`, `RECORD_S3_REGION`, `RECORD_PREFIX`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | The bucket of [past broadcasts](#past-broadcasts), as the recorder's; the region defaults to `auto` | no past broadcasts |
| `EMOTE_S3_ENDPOINT`, `EMOTE_S3_BUCKET`, `EMOTE_S3_REGION`, `EMOTE_S3_ACCESS_KEY_ID`, `EMOTE_S3_SECRET_ACCESS_KEY` | The bucket of [channel emotes](#emotes) and [avatars](#channel-avatar), which controld reads and writes; the region defaults to `auto` | no emote or avatar uploads or images |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | Google's OAuth client for [recordings on YouTube](#recordings-on-youtube); needs `TWO_FACTOR_KEY` | not offered |
| `METRICS_ADDR` | Address that serves Prometheus metrics at `/metrics`, such as `127.0.0.1:9102` | none |

`controld` refuses to start without `BREVO_API_KEY` or `MAIL_DIR`, so a deployment
cannot silently drop email.

## Storage

Postgres, as section 4.8 of the [architecture plan](../docs/architecture-plan.md)
chooses for chat. The schema is in `auth/migrations`, `qoe/migrations`, `vod/migrations`, `emote/migrations`, `channel/migrations`, `follow/migrations`, `history/migrations` and `layout/migrations`, each
with its own goose version table, applied under a Postgres advisory lock. Tests and `make control` run Postgres 18 through
`github.com/fergusstrange/embedded-postgres` (`internal/pgtest`), which downloads
the binaries from Maven Central on first use, checks their SHA-256 and caches
them in `~/.embedded-postgres-go`. No Docker is needed. `go test ./auth` uses a
free port, or `AUTH_TEST_DB_PORT`.

### Live directory stills

`controld` polls the live directory once a second. For each broadcast it
requests the smallest video variant at least 360 pixels high every 30 seconds.
It retries a missing playlist after five seconds. Only a new full segment
produces a JPEG. Parts and unchanged segments never refresh the timestamp.

Set `STILL_HLS_URL` to a loopback HTTP address. The default is
`http://127.0.0.1:4470/{broadcast}/index.m3u8`. The production-server unit uses port 4707.
The worker accepts relative packager filenames and refuses redirects.
It caches the init segment by URI and the last two JPEGs in memory per live
broadcast. It shares the two ffmpeg slots with recording and clip posters.

The optional directory field `still` points to
`/api/stills/{broadcast}/{unixMilliseconds}.jpg`. The origin returns 404
with `no-store` for unknown versions, images at least a minute old and
broadcasts the worker has seen go offline. Clients may cache a successful
response for 60 seconds. Show a fallback tile if the field is absent or the
image request fails.

To roll out this change on the production server, replace only `bin/controld` and
`switch-tv-control.service`, run `systemctl daemon-reload`, then restart
`switch-tv-control`. A full install restarts media units and interrupts streams.

### Channel events for the desk and browser sources

With `CHAT_TOKEN_SECRET` configured, controld publishes to the same `NATS_URL`
as chatd (default `nats://127.0.0.1:4486`). Use the gateway configuration in
`deploy/chat/centrifugo.json`. Keep NATS private. The gateway verifies the signed
connection grant and subscribes the connection to one channel on the server.
Clients cannot select an events channel themselves.

A signed-in streamer or admin sends `POST /api/channel/events/token` for their
own channel. The reply contains `token`, `channel` (`events:<owner UUID>`) and
`expires_at` (UTC). The five-minute bearer grant has no chat identity. Keep it
in memory and out of URLs, logs and browser storage.

For #523, call `await channelEvents(gatewayUrl, receive)` from
`web/src/channel-events.ts`, then call `connect()` on the returned client.
Keep that client across reconnects and call `disconnect()` on teardown.
The SDK renews through the same POST using the owner session. A separate
source without that session needs a trusted owner to supply a fresh grant
through the third argument, an async grant provider called initially and
on renewal. A grant alone cannot mint another. Renewal stops on sign-out,
loss of access or a change of channel.

NATS subject `events.<owner UUID>` carries JSON with a random hex `id`, `at`
(Unix microseconds ordered by the running publisher), `type` and optional
`value`. Live and offline carry the broadcast, clip carries the clip ID,
and title and category carry the new text (missing means cleared).
Follow carries the viewer’s display name by default. When the viewer disables
name display, the server omits `value` entirely. Stream transitions follow
successful directory snapshots. The first snapshot reports active streams.
Delivery through the gateway is live only. Reconnects retain the client's timestamp
watermark and never replay missed events. Clients that need current state
after a gap should fetch a fresh snapshot.

Controld also stores each event it publishes under the channel, with the same
`id`, `at`, `type` and `value`, and deletes events older than 90 days during
its hourly cleanup. The `deck.changed` copy sent to the deck team's feed is
not stored a second time. A follower who hid their name is stored without it,
because the server leaves it out of the event. Changing that choice later does
not rewrite stored events. A restart announces the streams that are live again,
so the history can hold a second `live` event for one stream. A failed write is
logged and does not delay the live event.

A poll that starts publishes `poll` with its question as the value. A vote
publishes `poll` without one, for overlays to reread the tally, and is not
stored.

A signed-in streamer or admin reads their own channel's history with
`GET /api/channel/events`. The reply is `{"events":[…]}`, newest first, 50 a
page. For the next page send `before=<at of the last event>`; `type=follow`
narrows the list to one type, and `type` may repeat. A page with fewer than 50
events is the last. Signed-out requests get 401 and other accounts 403.

**Activity** in the desk's live controls shows that history with live events
added on top: follows, raids, redemptions, polls, clips, goals and stream
changes. Older events load at the end of the list. **Filter events** hides
kinds of event; the choice is kept in the browser for each account. **Pop out**
opens the feed in its own window (`/desk?popout=activity`). A `live` that
follows another within a day with no `offline` between them is the same stream,
listed once.

The bell in the top bar has a **My channel** tab for streamers: follows,
incoming raids, redemptions and chat ban appeals, newest first, each linking to
the dashboard section that deals with it. `GET /api/channel/events/away`
returns the newest 50 as `events`, when the streamer last looked as `seen`
(0 if never) and how many are newer as `unread`, counted up to 100. Showing the
tab sends `PUT /api/channel/events/seen` with `{"at":<at of the newest>}` (204),
so the count carries across devices; the mark never moves back or past now.
Both answer as the history does to other accounts.

Ban appeals reach the history from chatd's `CHAT_APPEALS` stream, which
controld reads through its own consumer when chat is configured, so appeals
sent while it was down are recorded too. They are not published live. A
decided appeal that controld had not read is not recorded.

### Follower and clip alerts in OBS

Preview `/alerts.html?demo=1` without an account or event connection. For a
live source, open `/alerts.html?setup=1` in a signed-in streamer browser off
air. Add `/alerts.html` on the same site as a browser source in OBS. Choose
Interact and paste the single-use code within five minutes. Never put the
code or credentials in the source URL.

The source shows two alerts at a time. Set `?max=1`
through `?max=5` to change the visible count. It remembers the last 256
alert IDs and keeps up to 32 waiting alerts, dropping the oldest waiting
alert when full. Demo alerts stay visible.

To try the real source, a signed-in streamer or admin chooses a type under
**Alerts** in the desk's overlay section, or sends
`POST /api/channel/alerts/test` with `{"type":"follow"}` as JSON. `type` is
`follow`, `clip`, `redemption` or `raid.in`. The reply is 204. Each account can
send one a second; sooner gets 429. The event goes to the sender's own channel
with `"test":true` and made-up names. Every paired alerts source shows it like
a real one, as does the Stage mix while its alerts layer is on, so viewers see
it if the source is on air. The history, the desk's activity feed, automatic mix
rules and chat's raid announcement ignore it.

**Alert settings** in the desk's overlay section is an editor: an event's alerts
on the left, a preview in the middle and the chosen alert's words, files and style
on the right. It switches each type on or off and sets an alert's seconds on
screen (1 to 99) and message (up to 160 characters). A blank message gives the
standard wording. A channel that never saved them shows
follows, raids, redemptions and clips for six seconds each, and no poll results
or reached goals. In a message:

| Type (`key`) | `{name}` | `{amount}` |
| --- | --- | --- |
| New follower (`follow`) | follower, or "Someone" if hidden | empty |
| Incoming raid (`raid`) | raiding channel | its viewers |
| Reward redemption (`redemption`) | viewer | the reward's cost |
| New clip (`clip`) | empty | empty |
| Poll result (`poll`) | winning choice, or choices tied | its votes |
| Goal reached (`goal`) | empty | the goal's target |

The source announces a poll that closes while it is connected, and only if
somebody voted.

Each type can carry an image (PNG, GIF or WebP, up to 2 MB and 4096 pixels a
side) and a sound (MP3, or Ogg Vorbis or Opus, up to 1 MB and 15 seconds) with a
volume of 0 to 100. `PUT /api/channel/alerts/image` and `.../sound` take the file
itself as the body and answer `{"file":"…","url":"…"}`; the file is used once a
save names it in `image` or `sound`, and replies then carry `image_url` and
`sound_url`. The server decides the type from the bytes and measures a sound's
length from its frames or pages. The files are in the emote bucket under
`alerts/`, served to anyone at `/api/alert-media/{channel}/{file}`, since the
source cannot send its credential for an image or a sound. A save deletes the
files the earlier one named and it does not; an upload never saved is deleted by
a later upload after a day. A channel keeps at most 150 files. Without
`EMOTE_S3_*`, uploads answer 503.

The source plays a sound when its alert appears and stops it when the alert
leaves, so give an alert at least as many seconds as its sound. OBS plays it
without a click; to hear it in the mix, turn on **Control audio via OBS** in the
source's properties. An ordinary browser tab may stay silent until clicked.

A type can hold up to 10 variants, each with its own message, image, sound,
volume and seconds, and a switch. A variant can require a minimum amount: a
raid's viewers, a reward's cost, a poll winner's votes or a goal's target; follows
and clips have none. The first variant that is on and matches is shown. With
`randomize`, one of the matching variants is picked by their `weight` (1 to 100).
When none matches, the type's own message and media are shown. Redemption events
carry the cost as `amount` for this.

Every alert, standard or variant, has a `style`: `font` (`""` for the system's,
`gabarito`, `mono` or `serif`), `size` in pixels (8 to 96, or 0 to fit the
source's width), `color` (the text), `accent` (the bar) and `background` as
`#rrggbb` or empty, `opacity` of the background (0 to 100), `padding` in pixels
(0 to 64, or `null` to grow with the text), `radius` (0 to 48), and `in` and `out`
animations (`""`, `fade`, `slide-up`, `slide-down` or `pop`). The out animation is
the last 0.4 s of the alert's seconds. With `opacity` 93, `radius` 8 and the rest
empty the source looks as it did before alerts had styles. A browser that asks for
reduced motion gets a fade instead of a slide or pop. There is no custom HTML or
CSS.

The editor's preview is `/alerts.html?preview=1` in a frame, drawn as an 800 by
450 source. It connects to nothing: the desk hands it the alert to show. Changes
are kept until **Save** or **Discard**, and leaving the desk with unsaved changes
asks first.

`GET /api/channel/alerts` answers
`{"alerts":{"follow":{"enabled":true,"seconds":6,"message":"","image":"","sound":"","volume":100,"style":{"font":"","size":0,"color":"","accent":"","background":"","opacity":93,"padding":null,"radius":8,"in":"","out":""},"randomize":false,"variants":[]},…}}`
to a signed-in streamer or admin, and `PUT` takes the same shape with all six
types; a field left out gets its default. A variant also has `id` (lower-case
letters and digits, unique within its type), `enabled`, `min_amount` and
`weight`. A save
publishes `alerts.changed`, and the source reads
`GET /api/channel/alerts/source` with its credential then, when it starts and when
it reconnects. These settings are for `alerts.html`; the Stage mix's alerts layer
keeps the defaults.

The desk calls `POST /api/channel/events/pair`. Codes are held in memory
and expire on server restart. The source sends the code as a bearer to
`POST /api/channel/events/source` without cookies. It keeps the five-minute
gateway token in memory and the events-only renewal credential in local
storage. Sources sharing that origin and browser profile share the pairing.
Renewal checks the owner's current role and extends access for 30 days.
Signing out of the desk does not sign out OBS. **Replace pairing** in the desk's
**OBS sources** list sends `DELETE /api/channel/events/pair`, which ends every
paired source and any unused code. Renewal and source state requests are refused
at once; an event connection already open lasts until its token runs out, at most
five minutes. Then pair one source with a new code and refresh the others. Clear
source storage to pair a different account. Treat the browser profile as private.

The **OBS sources** list in the desk's overlay section has the address and a
sample preview (`?demo=1`) of each page: alerts, chat, goals, poll, prediction,
presentation, link deck and clip room. Chat and prediction pages are public and
need no pairing.

A signed-in viewer can read or update the account-wide choice with
`GET` or `PUT /api/me/follow-alerts`. Send `{"show_name":false}` as JSON
to hide the name on future follows and in follower lists. This cannot recall
earlier alerts.

### Follower list

`GET /api/channel/followers` returns who follows the caller's own channel, for
the producer desk's **Followers** section (`/desk#followers`). It needs a
streamer or admin session; other accounts get 403. `q` searches names, `sort`
is `newest` (the default) or `oldest`, and `page` counts from 1, 50 a page.
The reply is `{"total", "hidden", "matches", "page_size", "followers":
[{"name", "followed_at"}]}`. A follower who hid their name from alerts is in
`total` and `hidden` and nowhere else, so no search or follow date points at
them. The choice is read on each request, so hiding or showing a name changes
the list at once.

## Broadcast history

`controld` keeps a row for every live broadcast in `broadcast_sessions`: the channel's
broadcast name, when the stream started and ended, the title and category it started with,
and the recording it made, if any. `broadcast_minutes` holds each minute of it: the most
viewers counted at once, and the chat messages, follows and clips made in that minute.
Both hold counts only, nothing about who watched or wrote. They are never pruned, like
`recording_stats`, so they outlive `QOE_RETENTION` and a recording the bucket has deleted.

`broadcast_sources` counts where viewers came from, by minute: `home`, `browse` (with
category, tag and search pages), `following`, `reminder` (the notification bell), `raid`,
`link` (the address opened with no referrer: a shared link, a bookmark or typed), `zaal`
(another page of Zaal) and `outside`, with the site's registrable domain (`example.co.uk` for
`old.forum.example.co.uk`). The player sends it with its heartbeat
([web/src/entry.ts](../web/src/entry.ts)); a viewer counts once per broadcast, and only once
it is live. No address, subdomain or viewer is stored. A signed-in streamer or admin reads
their latest 10 streams' counts and the total with `GET /api/channel/sources`, at most 20
rows a list.

A signed-in streamer or admin reads how playback went on their own channel's latest 10
streams with `GET /api/channel/playback`, which the producer desk shows. Each stream's
`playback` is what `controld qoe-report -broadcast <name> -from <started_at> -to <ended_at>`
prints for that window (`to` is now while on air): viewers, how many ended on MoQ and on
LL-HLS, and per tier the median and 95th percentile delay and the stalls per viewer-hour.
A stream that started before `QOE_RETENTION` ago has `expired` set and no figures, since
some or all of its events are gone.

It looks at the directory every 10 s. A broadcast that goes unseen for up to 2 minutes
carries on; after longer it has ended, at the time it was last seen. A new recording
starts a new row, since the recorder names one for each time a stream is published, and it
is looked for once a minute. A recording still being made carries on its row however long
`controld` was down. A stream that is not recorded has no recording, and its row carries
on through any gap of 2 minutes or less.

A minute's `viewers` is filled while it runs. Its `chat_messages`, `follows` and `clips`
are null until about 3 minutes after it ends, when they are counted once. Follows are those
that still exist then. Chat is read from the retained replay, as summaries read it; if the
chat does not answer for an hour, or runs without `CHAT_TOKEN_SECRET`, `chat_messages`
stays null.

### Reading it

Only the channel's streamer or an administrator can read these. Responses are private and
uncached. Both take `?broadcast=` and default to the caller's own channel.

| Method and path | Result |
|---|---|
| `GET /api/channel/streams[?from=TIME&to=TIME]` | `streams`: the newest 100 finished broadcasts, or with both `from` and `to` (RFC 3339, at most 367 days apart, else 400) every one that started in [from, to), newest first, each with `id`, `started_at`, `ended_at`, `title`, `category`, `recording` (empty if not recorded), `minutes` (how many were sampled), `average_viewers`, `peak_viewers`, `chat_messages`, `follows`, `clips` and `counting` |
| `GET /api/channel/streams/{id}` | `stream` as above, `previous` (the channel's finished broadcast before it, or null) and `minutes`: `at`, `viewers`, `chat_messages`, `follows`, `clips` |
| `GET /api/channel/streams/{id}/minutes.csv` | that broadcast's minutes as a CSV file |
| `GET /api/channel/trends.csv?from=TIME&to=TIME&group=day\|week\|month[&tz=NAME]` | a CSV file with one row for each period of [from, to): `Streams`, `Average viewers`, `Peak viewers`, `Follows`, `Time streamed (seconds)` and `Chat messages`. Periods are cut at the midnights of the time zone `tz` (such as `Europe/Paris`; UTC if left out) |

A broadcast that is still live is not listed. A figure nothing is known about is null,
never zero. While any minute waits to be counted, `counting` is true and the totals of
chat messages, follows and clips are null. If the chat could not be read for some minutes,
`chat_messages` adds up the others.

The desk's **Past broadcasts** section shows one of these broadcasts at a time: tiles with
the change from the one before, and a timeline that marks the minutes with chat messages,
follows and clips. A mark opens the recording at that time. The time is measured from the
recording's first frame, so a gap inside a recording puts later marks that much late. A
long broadcast puts several minutes under one mark. Playback quality under it comes from
the summary below, and a recording with no stored broadcast still opens that summary.

The desk's **Trends** section charts a range of 7, 30 or 90 days, or a custom one of up to
366 days, by day, week (from Monday) or month, in the browser's time zone. A broadcast
counts on the day it started. Average viewers weighs each broadcast by its sampled minutes,
peak viewers is the highest minute, and time streamed, follows and chat messages are added
up. **Download CSV** there saves the chosen range by the chosen period, and the one under a
broadcast in **Past broadcasts** saves its minutes. Both files have UTC times and counts
only, and leave a cell empty where a figure is unknown. The figures are explained to streamers in the
[site's docs](../site/docs/index.html).

## Private broadcast summaries

The link under a finished recording opens the desk. A recording that has a stored
[broadcast](#broadcast-history) shows its figures; the estimates below stand in for one that
has none, and supply the playback quality for one that has.
Only the channel's streamer or an administrator can read
`GET /api/vods/{broadcast}/{recording}/summary`. Responses are private and uncached.
The source index supplies the first frame's capture time and the playable duration.
The window includes the start and excludes the end. Without a capture clock only
the count of remaining clips for this recording is available.

Peak and average estimate concurrent viewers from distinct player sessions with
latency samples in each five-second interval. The average includes empty intervals
and the final partial interval. Like the QoE report, the query selects events by
receive time. It groups samples by player time when that falls inside the window,
otherwise by receive time. Missing samples, delayed batches and retention can
lower the estimates. No latency samples means both estimates are unavailable.
The existing QoE report is unavailable if there are no retained events or the
report fails.

Follows count relationships created during the broadcast that still exist.
Chat counts retained replay messages, excluding deletions. Storage limits can
shorten replay history. Chat is unavailable outside the replay retention period,
when the broker is unavailable or when the read exceeds three seconds.
Unavailable counts are JSON null. An empty QoE string means unavailable.

### The roles table

The producer desk's **Roles** section (`/desk#roles`) lists the channel's chat
moderators, VIPs and deck helpers together, one row per account, and can show one
role alone. It adds and removes them with the calls below and in
[deploy/chat/README.md](../deploy/chat/README.md#channel-moderators); removing
asks first. The Chat and Link deck sections link to it.

`GET /api/me/roles` needs a session (401 without one) and returns two lists:

- `roles`: who holds a role in the caller's own channel, each with `name`, `role`
  (`moderator`, `vip` or `helper`), `changed_at` and the three helper permissions.
  It is empty for anyone but a streamer or admin.
- `channels`: the channels the caller helps run, each with `channel` and its `roles`,
  shaped the same without `name`.

`changed_at` is when the role was given (for a helper, when the permissions were
last set), and null for a role given before the column existed.

The producer desk shows a **Channel** switcher when `channels` is not empty. Choosing a channel you moderate or help with opens
`/desk?channel=<name>`; a deck helper who does not moderate gets the link deck only.
A channel where you are only a VIP has nothing to run, so the switcher opens its
channel page.

### Link deck settings

In Account → Channel → Link deck, a streamer can save the submission command
(default `!submit`, blank for links without a command), restrict submissions to
followers, allow duplicates and request chapters. Submissions start disabled.

`GET /api/me/deck` returns the owner's settings and helpers. `PUT /api/me/deck`
replaces the settings. `PUT /api/me/deck/helpers/{name}` grants or replaces
any combination of review, now-playing and curation permissions. `DELETE` on
the same path revokes them. The API requires a streamer or admin session and
always uses its own channel. Helper changes require the chat audit log.
They do not change chat roles. Deleting the channel removes all deck
rows for that channel.

### Quick add from a bookmark

In **Account → Channel → Quick add**, choose **Create quick-add token**.
Zaal shows the token once and saves it in this browser. Keep it private.
Drag **Add to Zaal** to the bookmarks bar. Stay signed in as the channel
owner. On a public page, click the bookmark, check the address, remove
private query parameters and choose **Deck** or one of your
[link shelves](deck/SHELVES.md). Only **Add link** saves the page.

Deck links are approved immediately. The usual duplicate and AI settings
apply. Shelf links get metadata only and appear on any active share link.
If a site blocks bookmarklets or pop-ups, open `/account?quick-add`
directly and paste the link.

**Replace quick-add token** enables this browser and invalidates the old
token. **Revoke quick-add token** disables quick add. Neither action resets
the limit of 20 successful adds per rolling minute, shared across the
channel’s deck and shelves. The next add returns HTTP 429 until a slot opens.

All calls under `/api/me/deck/quick-add` require a streamer or admin session
and act only on that account’s channel.

- `POST` issues a random 256-bit `zq_` token and sets a Secure, HttpOnly,
  SameSite=Strict cookie scoped to this API path for one year. The server
  stores only its SHA-256 hash. `DELETE` revokes it and clears the cookie.
- `GET` returns the channel name, whether a token is active and whether
  this browser has it. The bookmark itself contains no credentials. It
  opens Zaal without an opener or referrer. The page address travels in a
  fragment, which Zaal clears before rendering the confirmation.
- `POST /add` also needs the matching cookie. Send JSON such as
  `{"channel":"Alice","url":"https://example.org/news"}` for the deck.
  Include a `shelf` ID to save there instead. Success returns 204.
- The separate goose history `deck_quick_add_db_version` creates
  `deck_quick_add`. It holds the hash and the last 20 add times. Deleting
  the channel removes the row.

### Deck AI summaries

Summaries start off. An admin opens Moderation for the channel, saves its
monthly limits and chooses **Allow AI summaries**. The owner can then choose
**Turn on AI summaries** under Account → Channel → Link deck. Either party
can turn them off.
Revocation clears the owner's opt-in, so a later grant needs fresh consent.

- Admins read and change the grant with `GET` and `PUT` on
  `/api/channels/{channel}/deck/ai`. Changes require the chat audit log.
- `GET /api/me/deck` returns `ai_granted` and `ai_enabled` beside the settings.
  Only `PUT /api/me/deck/ai` changes the owner's choice. Both AI endpoints
  accept `{"enabled":true}` or `{"enabled":false}`.
- Approval saves the local DMCA rating and queues work only when both
  switches are on. Controld waits for extraction, checks access again and sends
  up to 5,500 characters of extracted text to the [configured provider](../deploy/tv/README.md).
  The model gets no fetch tool, separate URL, chat message or moderator notes.
  Turning either switch off cancels queued work. It cannot recall text already sent.
  Previously saved results stay on the item.
- Each item gets one attempt. The worker claims the item before sending.
  A restart during the call, missing key or text, refusal, timeout (12 seconds),
  response over 64 KiB or invalid answer leaves only `dmca_risk` in
  `deck_items.enrichment`. The deck can show “No summary” and the local rating.
  DMCA risk is advice. Check the rights before playing anything on stream.
- A valid result adds `summary`, `credibility`, `topics` and `content_warning`.
  It can raise the host rating but cannot lower it. Committed changes publish
  `deck.changed` so connected clients can refresh. The fixtures in
  `deck/ai/testdata` exercise both wire formats offline.

#### Monthly AI limits

Moderation shows the selected channel's calls, input and output tokens and
spend beside platform calls and spend for the current UTC month. Choose
**Refresh usage** to read the latest totals. The form accepts US dollars
with up to six decimal places and a whole number of calls. Both start at
zero. Changing limits never grants access or restores consent. Revoking
access keeps the limits and usage.

The admin grant endpoint also accepts a separate PUT with both
`monthly_budget` (integer millionths of a US dollar) and `monthly_calls`.
Omit `enabled` from that request. The admin GET includes `usage`. Only
admins see the amounts. The producer deck shows the reason for a pause
while both switches are on. Refresh the deck after a reset or a change on
another channel.

- A paid model stops when either dollar budget is reached. A model with
  both prices explicitly zero uses the two call limits instead. Zero
  stops dispatch. Missing or invalid [provider and price settings](../deploy/tv/README.md)
  also stop dispatch. Items skipped during a pause keep the local rating
  and are not retried.
- The worker counts each attempt before contacting the provider, including
  attempts that fail. It adds reported usage even for a refusal, invalid
  answer or revoked grant. It rounds the combined input and output charge
  up to the next whole microdollar per call. The last paid call can cross
  a limit because token counts arrive after dispatch. Workers allow only
  one outstanding paid call across the platform per month.
- Incomplete paid usage (including a timeout without counts) or a worker
  crash leaves the platform reservation in place. After 30 seconds an
  outstanding call is treated as unresolved. Check the provider's billing
  records before reconciling the monthly totals and clearing
  `ai_platform_usage.pending_since`. Otherwise paid calls stay paused until
  the next month. Reported spend can be incomplete during this pause.
- Counters use the UTC month of dispatch, even if the response arrives
  later. A new month starts fresh automatically for new attempts. Switching
  models does not reset calls or reprice old usage. Deleting a channel
  removes its `ai_usage` rows and leaves anonymous platform totals intact.

### Related reports

On the producer desk, expand an approved article and choose **Find related
reports**. The button requires a configured search service, an extracted title
and both AI switches. Anyone with producer deck access can use it. Opening the
deck or expanding an item sends nothing to search.

`POST /api/channels/{channel}/deck/{id}/related` takes no input. Controld checks
the channel, approval, article kind and both switches before serving cached
reports, before search and before saving results. It sends only words from the
first 240 characters of the extracted headline to the operator's SearXNG news
search. The query excludes title overrides, URL fields, page text, account
details, chat and notes. Turning AI off cannot recall a request already sent.

A successful response lists up to five other outlets, one link per domain.
Controld never fetches those links. PostgreSQL caches titles and URLs per item
for 24 hours, including empty results. The hourly cleanup removes expired
entries. Deleting the item also deletes its cache. One shared slot admits one
search at a time across all channels and processes, with at least one second
between calls. A busy slot returns 429. A failed search returns 502 without
caching the failure. After a crash the slot reopens within ten seconds.

See the [provider decision](../docs/newsroom-integration-plan.md#36-related-coverage)
and [operator setup](../deploy/tv/README.md#related-reports).

### Deck submissions from chat

Turn on submissions in Account → Channel. The default command is `!submit`
followed by links. Set another command or leave it empty to accept links
anywhere in an admitted message. With followers only enabled, the sender
must follow the channel. A held message can enter the deck on approval.

Chatd checks the command on the internal API before sending a link message
through CHAT_INTAKE. If settings are unavailable the message stays in chat
and skips the deck. Controld checks the current settings again, takes up to
five HTTP or HTTPS links and drops trailing punctuation. Pending and approved
items collect additional submitters unless the channel allows duplicates.
The comparison ignores host case, default ports, fragments, tracking parameters
and query parameter order. Played or rejected items never absorb submissions.

After the transaction commits, one worker reads metadata and plain text from
pending or approved links. It uses the [shared extractor](deck/extract/README.md)
and never calls a model. A failed lookup leaves the URL available without a
retry. An interrupted lookup resumes after restart. Set `YOUTUBE_API_KEY` on
controld to enable YouTube Data API lookups and public captions.

Each item retains its original chat text and the messages from its submitters.
The hourly cleanup deletes rejected items and those messages seven days after
rejection. Changing an item back to pending cancels that expiry.

### Viewer questions

With deck submissions on, send `!question What happens next?` in chat.
The same followers-only rule applies. The question is a chat message that
other viewers can see once admitted. Held messages wait for chat approval.
A question containing a URL stays a question even when the channel collects
all links. Each account can queue one question every 20 seconds across
channels. Extra messages remain in chat and skip the queue.

In **Moderation → Triage**, choose **Approve question** to make a question
available on the producer desk. Approval alone leaves the overlay unchanged.
Owners, admins and helpers with **Set now playing** can choose **Show on
overlay** from the desk or from Triage if they also have review access.
Showing another question replaces the selection. **Hide from overlay** keeps
it approved. **Mark answered** closes it and clears it if selected.
Reviewers without playback access can close only off-screen questions.

The triage and deck responses include up to 100 open questions, selected
first and then newest first. The desk only returns approved questions to
callers with playback access. Send `PUT /api/channels/{channel}/deck/questions/{id}`
with JSON `{"action":"show"}`, using `approve`, `show`, `hide` or `answered`.
Changes require the shared chat audit log and send content-free
`deck.changed` events after commit. The additive migration uses
`deck_question_db_version`. Deleting a viewer clears their selection,
removes their ID and replaces their question text with “deleted user”.
Deleting a channel removes its questions.

### Triage submitted links

Open Triage on the moderation page. For another channel, use
`/moderate?broadcast=alice.hang&tab=triage` with its broadcast name.
The streamer, admins, platform moderators, that channel's moderators and
helpers with **Review submissions** can use it. Helpers with only deck
permissions see Triage alone.

Tab through the link, notes, trigger warning and segment. Pick a segment
or type a new name. With either decision button focused, press **A** to
approve or **R** to reject. Enter or Space activates the focused button.
Edits stay in the tab until the decision saves them together. Refresh queue
checks for changes without dropping edits on items still in the list.

- `HEAD /api/channels/{channel}/triage` checks access. `GET` returns the
  newest 100 pending items and the channel's segment names. Each decision
  frees a place for an older item. Link submission messages, extracted
  bodies and thumbnails stay off this page.
- `PUT /api/channels/{channel}/triage/{id}` accepts JSON with `action`
  (`approve` or `reject`) and optional `notes` (1,000 characters),
  `trigger_warning` (200) and `segment` (80). Names match within the channel
  ignoring case. The first decision wins. A stale or foreign item returns
  409. Approvals append in `position` order with `approver_id` and
  `approved_at`. The audit log records the reviewer and action.
- `POST /api/channels/{channel}/triage/token` grants five minutes on
  `events:deck-<owner UUID>` alone. Every API call checks the current session
  and permissions, including renewal. A revoked grant can still receive empty
  notifications until expiry. A refused refresh clears the queue.

After a submission commits, a metadata result saves or a decision commits,
`events.Publish.DeckChanged(owner)` sends `deck.changed` to both the deck
feed and the existing owner feed. Each event has only `id`, `at` and `type`.
The ID identifies the event. Refetch authorized state on connection,
reconnection and each change. Notifications have no replay. The gateway
needs the updated events channel pattern in `deploy/chat/centrifugo.json`.

### Deck team availability

Open **Team availability** beside **Link deck** on the producer desk.
For someone else's channel, use `/desk?channel=alice`. Enter an optional
note of up to 200 characters and choose green, yellow or red. Each update
replaces your status and note for that channel and starts a fresh six hours.
The desk refreshes every 15 seconds, on focus and on **Refresh availability**.

Only the channel owner, channel and platform moderators, admins and helpers
with any deck permission can read or set availability. This gives them no
additional access to approved links, moderator notes, settings or event feeds.

- `PUT /api/channels/{channel}/deck/availability` accepts JSON such as
  `{"status":"yellow","note":"Back after the break"}`. The session identifies
  the author. A successful update returns 204.
- `GET` on the same path returns an array of current entries with `name`,
  `status`, `note` and `remaining_ms`. Both requests check current grants.
  Reads exclude former members and expired entries. The desk uses the
  remaining time to clear entries between refreshes.
- Deck migration `00004` adds `deck_availability`. The database sets the
  deadline. The hourly cleanup deletes expired rows. Deleting the channel
  or the author deletes their entries.

### Run the link deck

To prepare a show in advance, [save links to a shelf](deck/SHELVES.md),
share the list or send approved copies to the deck.

Open **Link deck** on `/desk`. Helpers and admins working on another
channel use `/desk?channel=alice`. Approved links appear in segment
order, with unassigned links last. Expand a title to read the notes and
open its source. Expanding another title closes the first. A missing
summary does not hide DMCA advice.

Drag a title onto another item or use **Move up** and **Move down** on a
phone or keyboard. Moving across a segment heading adopts the destination
segment. **Set now playing** marks one link as current. Switching to a new link
or choosing **Finish** marks the previous link played and removes it from
the approved list. Expanding a link alone never changes playback.

Anyone in chat can send `!video` to ask Zaal for the current title and link.
The producer can also choose **Post to chat** next to **Finish**. Both use
the same 15-second cooldown per channel. Chatd claims an expiring key in
the `CHAT_VIDEO` JetStream bucket before sending through normal bot
moderation. A held post waits for review. Commands during the cooldown
or while nothing is playing get no reply. When a title is missing or too
long, Zaal keeps the full link and uses as much of the title as fits.

- `GET /api/channels/{channel}/deck` returns approved items and the caller's
  two permissions. Owners and admins have both. Helpers need at least one.
  Chat moderation and triage alone grant neither. The response includes
  only the summary, credibility, topics, DMCA risk and content warning from
  enrichment. Raw chat and extracted text stay private.
- `PUT /api/channels/{channel}/deck/{id}` accepts JSON. Use `action` of
  `before` or `after` with a `target` item ID to move a link (`can_curate`).
  Use `play` or `finish` without a target for playback (`can_set_now_playing`).
  Stale or foreign items return 409. Writes serialize with triage. The
  active item has `status='approved'` and a non-null `on_screen_at`.
  Finishing preserves that timestamp and sets `played_at` and `status='played'`.
- Use `post` without a target to send the current item to chat. This requires
  `can_set_now_playing`, leaves playback unchanged and returns 409 if the
  item is no longer current. A post during the cooldown returns 429.
- Each committed change sends `deck.changed` to both feeds. Starting a
  different item also emits one content-free `deck.now_playing` on the
  owner feed for stream-control rules. Repeating play on the current item
  emits nothing. The desk reuses the owner's activity connection. Other
  producers get the restricted deck feed from
  `POST /api/channels/{channel}/deck/token`. Both refetch on reconnect.

### Show the deck in OBS

On your producer desk, choose **Get pairing code** under **OBS sources**. Add the
displayed URL ending in `/deck-overlay.html` as an OBS browser source.
To show the next approved title in desk order, append `?next=1` to that
URL. While off air, choose **Interact**, enter the single-use code within
five minutes and click **Pair**. Keep the code out of the URL. Other paired
sources in the same browser profile and site share this channel.

**Set now playing** shows the title and any trigger warning on a transparent
background. The title override takes priority. If the current title is
missing, OBS shows “Title unavailable”. A missing next title hides the
up-next line. **Finish** clears the link. A selected question stays on
screen independently, including when no link is playing.

`GET /api/channel/deck/source` requires the paired source bearer credential.
It returns `null` while idle. A playing link adds `title`, optional
`trigger_warning` and, only with `?next=1`, optional `up_next`. A selected
question adds only `question`, rendered as plain text. The source sends
no cookies. It reads the snapshot on load, on reconnect, on each
`deck.changed` event and periodically in case an event was missed.
Link URLs, unselected questions, notes, submitter identities and
enrichment stay off the source.

### Recording chapters

Turn on **Start a chapter when opening a link** in Account → Channel →
Link deck. Each new **Set now playing** action marks the recording. Expanding,
reordering, repeating play or finishing an item adds nothing. The chapter
uses the title override, then the extracted title, then “Untitled link”.
Viewers can select a chapter below the player to rewind a live broadcast
or seek in a finished recording. Each tick on the seek bar marks a chapter.

The play transaction stores the item's `on_screen_at` in `vod_chapters`.
Every two seconds controld checks for an uploaded source segment covering
that instant. It adds the time since the segment's first captured frame to
the segment's position in the HLS playlist. A mark can take a few seconds
to appear while the recorder uploads media and the watch page refreshes.
After 30 seconds without a match, controld discards the mark. Offline plays,
gaps and segments without capture times produce no chapters.

`GET /api/vods?broadcast=NAME` includes an optional `chapters` array on
each recording, in playback order. Add `live=1` to include the growing
recording. Each entry exposes only `title` and `offset_ms`. The Go method
`(*vod.Handler).Chapters(ctx, broadcast, recordingIDs)` also returns the
deck item ID for matching show notes to chapters. Recording links use
`/watch/CHANNEL/recordings/ID?t=SECONDS`, with seconds equal to
`offset_ms / 1000`.

### Show notes and Discord

Only the channel owner can export show notes. Use the owner's session for
all four endpoints. Fetching notes or changing a webhook never posts a message.

- `GET /api/channels/{channel}/deck/notes?format=md` returns Markdown (the
  default). Use `format=json` for an `items` array. Each item has `id`, `title`,
  source `url`, `summary` and, when a chapter has resolved, `recording_url`.
  The list covers the channel's full played history in play order. Finish the
  current item to include it. The summary is empty if none was saved.
  Links use `PUBLIC_URL` and the chapter's whole-second offset. An offline
  play stays in the list without a recording link. If the source itself
  contains a Discord webhook, the export leaves the source URL blank.
- `PUT /api/me/deck/discord` saves or replaces the webhook. Send a JSON object
  with a single `url` string in the request body. Only
  `https://discord.com/api/webhooks/<id>/<token>` is accepted. The ID must be
  numeric and the token can contain ASCII letters, digits, underscores and
  hyphens. The API never returns the webhook.
- `POST /api/channels/{channel}/deck/notes/discord` with an empty body sends
  the same Markdown to the saved webhook. The export disables mentions and
  splits at 2,000 UTF-16 units, keeping links together. A missing webhook or
  empty list returns 409. If a single link cannot fit, the request returns
  422 before sending anything. Delivery stops at the first failure, including a
  redirect, and returns 502. Check Discord before retrying because earlier
  messages may have arrived and a retry starts from the beginning.
- `DELETE /api/me/deck/discord` removes the saved webhook even if export is
  disabled. All three successful writes return 204.

To enable Discord, set `DECK_DISCORD_KEY_FILE` on controld to a private file
containing 32 random bytes encoded as 64 hex digits. Use a dedicated key
and keep it separate from database backups. For systemd, a service drop-in
can use `LoadCredential=deck-discord:/etc/switch-tv/control/deck-discord-key`
and `Environment=DECK_DISCORD_KEY_FILE=%d/deck-discord` under `[Service]`.
Keep the source file root-only (0600). Controld reads it at startup and
seals each URL with AES-256-GCM bound to the channel ID. Changing the key
requires owners to save their webhooks again. Without the setting, downloads
still work and saving or posting returns 503.

### Channel points

Signed-in viewers see their own balance beside the chat box and on the
channel page. Both read `GET /api/channels/{channel}/points` every five
seconds while the page is visible, and on returning to the tab. The response
is private to the session. Sending `!points` asks Zaal to announce that
balance publicly in chat, addressed to the sender.

Account → Channel lets a streamer set bonuses for the first follow (300)
and first admitted chat message in each live broadcast (10). Setting a bonus
to zero consumes the same one-time credit. Refollowing never earns it again.
The watch amount and hourly cap apply only to live playback.
GET and PUT on `/api/me/points` read and replace all
four non-negative integer amounts for the signed-in streamer's channel.

`points.Apply` records a signed amount, reason and idempotency key in the
caller's transaction. The same key can be used independently in another
channel or by another viewer. Spends serialize per account and channel and
fail if the sum would go negative. Corrections require new entries.

Follows credit in the follow transaction. A durable consumer reads admitted
human messages from CHAT_REPLAY before any live sampling matters. The directory
marks the end of a broadcast when it observes the channel offline. A restart
during a broadcast keeps the same credit key. If an entire offline interval
passes unseen, the directory cannot distinguish the two broadcasts.

### Manage channel points

On the producer desk, open **Manage points**. Enter a viewer's account
name and a positive whole number, then choose **Grant points** or
**Remove points**. Moderators can open the desk for a channel such as
Alice at `/desk?channel=alice`. You cannot remove more points than
the viewer holds.

Only the channel owner can choose **Reset all points**. The desk asks for
confirmation and names the channel. A reset appends an offsetting entry for
each nonzero balance in that channel. It leaves other channels, lifetime
earnings, one-time bonuses already claimed and watch limits intact. Writes
to the same channel wait while the reset sums balances and commits.

`GET /api/channels/{channel}/points/manage` checks moderation access and
returns whether the caller owns the channel. POST to the same path with
`{"action":"grant","viewer":"Bob","amount":50}` or use `"remove"`.
A reset requires the lowercase channel name, for example
`{"action":"reset","confirm":"alice"}`. Each successful POST returns 204.
The chat audit log records who made each change and in which channel.
Adjustments include the viewer and amount. Resets include the number of
balances cleared. If the audit writer fails, the ledger change rolls back.

### Watch credit

The watch page sends a zero sample when visible live playback starts or
resumes, then reports active milliseconds every 30 seconds to
`POST /api/points/watch/{broadcast}?played_ms=30000`. Recordings, paused
pictures, stalls and hidden tabs do not report. The player reports playback
on trust. The server checks the session, directory and chat moderation
bucket, and awards nothing if it cannot confirm eligibility.

One locked row per channel and account counts at most the elapsed server
time across all tabs. Gaps over a minute add nothing. A new live start
resets partial progress. Every five minutes consumes one interval, even
at the rolling one-hour cap. The last award can be partial. Defaults are
10 points per interval and 200 per hour. Follow and chat bonuses do not
count toward this cap.

### Channel rewards

On the producer desk, enter a title, point cost, cooldown in seconds and
stock. Zero stock means unlimited. Cooldown applies to everyone redeeming
that reward. Enable optional viewer messages or overlay alerts per reward.
Retiring a reward removes it from the watch page after reload. Pending
requests remain on the desk, which refreshes the queue every five seconds.

The watch page lists `GET /api/channels/{channel}/rewards`. A signed-in
viewer posts a fresh request UUID and optional note to
`POST /api/rewards/{id}/redeem`. Retry the same request UUID to avoid
another charge. A queued or fulfilled order consumes one unit of stock.
A refund restores the unit and exactly the original cost, leaving the
cooldown in effect. Fulfilment and refund are final and mutually exclusive.

Owners create and retire offers at `/api/me/rewards` and read
`/api/me/redemptions`. POST to `/api/me/redemptions/{id}/fulfil` or
`/api/me/redemptions/{id}/refund` to settle an order. The optional alert
goes to the paired alerts source after the debit commits. It includes the
viewer name and reward title. Viewer messages stay in the private queue.

### Channel predictions

Open one prediction at a time from the producer desk. A moderator can use
`/desk?predictions=arena` for the Arena channel or send
`/predict 60 300 Who wins? | Red | Blue` in that channel's chat. The first
number is the betting window in seconds (30–1800), the second is the
largest stake. Separate 2–10 distinct outcomes with vertical bars. Chat
commands travel through normal chat admission and the durable intake
consumer. Controld checks current moderation rights when opening and
settling predictions.

A viewer can stake once per prediction, on one outcome. The stored birth
date must show age 18 or older on the current UTC date. Owners, platform
moderators, administrators and channel moderators cannot bet in channels
they moderate. A viewer can turn off **Show predictions** under **Chat
settings → Appearance**. The choice is saved in that browser.

Copy the prediction source URL from the desk into OBS. The source and
chat read the same public totals every two seconds while a prediction is
active. Odds show the pool divided by the amount staked on that outcome.
The server closes betting at the deadline even if a screen is behind.
Resolve after closing or cancel at any time. The payout includes the
winner's stake and equals the pool times that stake divided by the total
winning stake, rounded down per viewer. Any fractional remainder stays
uncredited. If no one backed the winner, cancel to return all stakes.

GET and POST on `/api/channels/{channel}/prediction` read the current pool
and open a prediction. POST to `/api/predictions/{id}/stake` with a
one-based outcome and amount, to `/resolve` with the winning outcome, or
to `/cancel` for full refunds. Each ledger key includes the prediction
UUID. A row lock orders bets and settlement, and the final result commits
in the same transaction as every payout or refund.

### Live raids

On the producer desk, choose another live channel and start a raid. Cancel
within ten seconds to keep viewers here. Under **Accept raids from**, on the
Channel protection card of Moderation settings, choose
everyone (the default), only channels you follow, or nobody. The desk uses
`GET /api/channel/raid`, `PUT /api/channel/raid/settings/{all|following|none}`,
`POST /api/channel/raid/{target}` and `DELETE /api/channel/raid`.

At the deadline controld checks both channels and the target's policy again.
It sends `raid.out` and `raid.in` with the same JSON value containing `from`,
`to` and the source directory count in `viewers`. The alerts overlay shows
incoming raids. One chatd posts the announcement as Zaal under normal chat
rules. Both services must use the same NATS broker.

Live watch pages check `GET /api/raids/{broadcast}` every two seconds, even
with chat closed. They ignore a handoff already present on arrival and open
the target's normal watch page for a new one. Past recordings stay put.
Handoffs expire after 30 seconds. Like the directory's live counts, countdowns
and handoffs live in one controld process and disappear on restart.

### Stream schedule

Channel owners can add or cancel upcoming starts on the channel Home tab.
The form uses the owner's local time. Each viewer sees their own local time.
The public calendar is `GET /api/channels/{channel}/schedule`. Owners POST
`{"starts_at":"2035-07-10T13:00:00Z"}` there or DELETE `/schedule/{id}` under
the same channel. A channel can list up to 50 upcoming starts.

The owner can also set a break with a first and a last day. PUT
`/api/channels/{channel}/vacation` with `{"starts_at":…,"ends_at":…}` (the end
is not part of the break and must be in the future), or DELETE it to end the
break. A channel has one break at a time. While one is set and not over, the
calendar answers it as `vacation` and Home says “On a break until …”. Starts
inside the break are left out of the calendar for everyone but the owner and
get no reminder, in the bell or in chat. Nothing is deleted: ending the break
early brings back the starts that are still ahead.

Followers can check the reminder box on Home. PUT or DELETE
`/api/channels/{channel}/reminders` toggles it separately from live alerts.
Unfollowing removes the preference. During the ten minutes before each
start the in-app bell shows one entry keyed by channel and time, with read
marks kept in the browser. No push notification is sent. Chatd claims one
due post at a time from the internal API and sends it as Zaal. A failed
send after reservation is not retried.

### Channel suggestions

On a channel's Home tab, signed-in viewers can post suggestions and vote
once per suggestion. Everyone can read the vote count, status and owner's
note. The owner can mark an idea planned, done or declined with a public
note. Suggestions and notes can each contain up to 500 characters.

GET or POST `/api/channels/{channel}/suggestions` to read the board or submit
`{"body":"More interviews"}`. PUT `/{id}/vote` under that path to vote.
The owner can PATCH `/{id}` with `{"status":"planned","note":"Next week"}`.
The owner, a moderator for this channel, a platform moderator or an admin
can DELETE `/{id}`. Deletion includes its votes and requires a successful
`removeSuggestion` entry in the chat audit log. If the audit service is
unavailable the suggestion stays visible. The audit write precedes the
database commit, so a failed commit can leave a record of an attempted removal.

### Raid history

On the desk, choose **Previous raid partners** or a tag to narrow the live
targets. Open **Raid log** to see counts, last times and the latest 50 raids.
Each completed handoff records both directions with the target's stream title
and category. Cancellations and refusals leave no entry.

Only the owner can read the log (GET `/api/channel/raid-log`), add a private
manual entry (POST with name, direction in or out, viewers, title and category)
or replace a partner's tags and notes (PUT with name, tags and notes). Manual
entries count locally and never send viewers or announcements.

### Automatic mix rules

On the producer desk, choose a scene, layer or media item in **Mix commands**.
Open **Automatic mix rules**, choose a trigger and command, then add the rule.
The checkbox switches that rule on or off. Only the channel owner can change
automation. Moderators can still issue individual commands.

GET `/api/channels/{channel}/mix-rules` lists rules. POST to the same path
with a trigger and the action and value from the mix command table. For
example, `{"trigger":"raid.in","threshold":10,"action":"show","value":"alerts"}`
turns on alerts for an incoming raid of at least ten viewers. Rules start
enabled unless you send `"enabled":false`. PUT `{"enabled":false}` to
`/api/channels/{channel}/mix-rules/{id}` to disable one.

| Trigger | When the command runs |
| --- | --- |
| `raid.in` | An incoming raid meets the positive viewer threshold. |
| `follow` | A new follow arrives, even if the viewer hides their name. |
| `goal.reached` | A custom or follower goal reaches its target. Editing ticker text leaves the completed goal alone. A new target or a reset custom count starts another goal. |
| `chat.minute` | Distinct admitted viewer messages reach the positive threshold in a UTC clock minute. Held and automated messages do not count. Approved holds count on delivery. |
| `deck.now_playing` | The deck publishes a now-playing event. This listener can run before the deck ships. |
| `live` | A new stream starts. A repeat announcement for the same stream ID has no effect. |

Controld listens to live NATS channel events and unsampled chat publications.
Events missed while disconnected are not replayed. In-memory chat counts
restart at zero when controld restarts. PostgreSQL keeps the rule and firing
records across restarts. The firing key is the rule ID and the event ID,
stream ID or minute. The command result, mix update and firing commit together.
A failed command records its reason and consumes that instance. Channel deletion
removes the rules and their firings.
