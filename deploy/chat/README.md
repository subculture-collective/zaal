# Chat

Each stream has a chat channel. Clients hold one WebSocket to a Centrifugo
gateway, and the [Go chat service](../../control/chat) handles what they send.
Signed-in users send; anyone can read. One gateway is enough until its
connections need more than one process, or its viewers must outlive it; then run
[several](#several-gateways).

```
client ⇄ Centrifugo gateway ── send, history, moderation (HTTP proxy) ──► chat service
              ▲                                                               │
              ├────────────────── NATS subject chat.<stream> ◄────────────────┤
              │                                                               │
        (live only)       JetStream: messages and deletions (history) ◄───────┤
                          JetStream: every message for 30 days (replay) ◄─────┤
                          JetStream: each user's messages, audit log ◄────────┤
                          JetStream key-value: bans, time-outs, slow mode,  ◄─┘
                            link rules, messages held for review
```

Every message passes the chat service's checks before anyone else sees it. The
service stamps it with the time it received it, logs it in JetStream for
history, and publishes it, [in a batch](#batching-and-sampling) with the
channel's others, on the subject every gateway with a subscriber listens to. The
gateways use Centrifugo's NATS broker in raw mode, which keeps no history of its
own, so history comes from JetStream.

## Run

```sh
make chat     # nats-server, the chat service and one gateway
make control  # in a second terminal: accounts, which issue chat tokens
make dev      # in a third: the web app
```

Sign up at <http://localhost:5180/account> (see
[control](../../control/README.md)), then open <http://localhost:5180/>, the watch
page with chat beside the video, or <http://localhost:5180/chat.html>, chat alone.
`?broadcast=live.hang` picks another stream's channel; the default is `test.hang`.
Without a session, or on `127.0.0.1`, which does not get the `localhost` cookie,
the pages only read. Everything listens on 127.0.0.1.

| Variable | Default |
|---|---|
| `CHAT_NATS_PORT` | `4486` |
| `CHAT_GATEWAY_PORT` (WebSocket clients) | `4487` |
| `CHAT_GATEWAYS` (how many, up to 8; see [Several gateways](#several-gateways)) | `1` |
| `CHAT_MORE_GATEWAYS_PORT` (the second gateway; the others follow) | `4531` |
| `CHAT_SERVICE_PORT` (gateways only) | `4488` |
| `WEB_PORT` (web app allowed to connect) | `5180` |
| `CHAT_DATA_DIR` (JetStream storage) | `.tools/chat/<nats port>` |
| `CHAT_TOKEN_SECRET` (also read by controld) | made once by `scripts/chat-secret.sh`, kept in `.tools/chat/token-secret` |
| `NATS_SERVER_BIN`, `CENTRIFUGO_BIN` | `.tools/bin/nats-server`, `.tools/bin/centrifugo` |
| `CHAT_GATEWAY_METRICS_ADDR` (Centrifugo's internal address; `/metrics` and `/health` move there) | unset: both on the client port |

If you change `CHAT_GATEWAY_PORT`, start the web app with
`VITE_CHAT_URL=ws://127.0.0.1:<port>/connection/websocket`.

The chat service reads these, from `make chat` too:

| Variable | Meaning | Default |
|---|---|---|
| `CHAT_BLOCKLIST` | File of blocked words and phrases, one per line; `#` starts a comment | none |
| `CHAT_USER_INTERVAL`, `CHAT_USER_BURST` | Per-user rate limit: a burst of messages, then one every interval | `1s`, `5` |
| `CHAT_BATCH_INTERVAL` | How often clients get new messages, `100ms` to `250ms` | `150ms` |
| `CHAT_BATCH_RATE` | Messages a second a channel delivers live before sampling | `30` |
| `CHAT_ADDR` | Listen address | `127.0.0.1:4488` |
| `NATS_URL` | NATS server | `nats://127.0.0.1:4486` |
| `CONTROL_INTERNAL_URL` | controld's internal API, which says who follows a channel, for [followers-only chat](#followers-only-chat), and lists a channel's emotes, for [emote-only chat](#emote-only-chat) | `http://127.0.0.1:4485` |
| `CHAT_REMOTE_ADDR`, `CHAT_REMOTE_PUBLIC_KEY` | Listen address for [gateways on other servers](#gateways-on-other-servers), and the file with the public key their viewers' proofs are checked with | none |
| `CHAT_METRICS_ADDR` | Address that serves Prometheus metrics at `/metrics`: calls by method and result (`switchtv_chat_calls_total`) | none |

Centrifugo's Prometheus metrics are on (`centrifugo.json`). Outside development,
give it an internal address so `/metrics` is not on the port clients reach. See
[deploy/monitoring](../../deploy/monitoring/README.md).

## Identity

A signed-in user connects with a [connection token](https://centrifugal.dev/docs/server/authentication)
from controld's `GET /api/chat/token`: a JWT signed with `CHAT_TOKEN_SECRET`
(HS256) whose `sub` is the account ID and whose `meta` holds the display name and
role. The gateway verifies it and passes both to the chat service; other clients
never see the token. A token lasts 5 minutes and clients fetch a new one before
it expires, so signing out or changing a role reaches chat within 5 minutes.

A client without a token is a **guest**: it can subscribe and read history, and
cannot send. Guests have no name, so a ban cannot be dodged by picking another.

## Client protocol

Use any [Centrifugo client SDK](https://centrifugal.dev/docs/transports/client_sdk)
against `ws://<gateway>/connection/websocket`.

1. Connect with the token, and give the SDK a function that fetches a new one.
   Connect without a token to read as a guest.
2. Subscribe to `chat:<stream>`, for example `chat:test.hang`. A stream name is
   up to 100 characters: words of letters, digits, `_` and `-`, joined by dots.
3. Once subscribed, call `chat:history` with `{"channel": "chat:test.hang"}`. The
   reply is `{"messages": [...], "deleted": [...], "pending": [...], "room": {...}}`:
   the channel's last 50 messages from the past 24 hours, oldest first, the IDs
   of up to 500 messages deleted or rejected in that time and of any among the
   50 that a [time-out or ban](#moderation) removed, the caller's own
   messages that [wait for review](#held-for-review), and the room's rules as
   the caller meets them. Call it again after a reconnect, and remove the
   deleted ones from the screen. When it is full and starts after the newest
   message the client had, the client missed some; the web chat marks the place. A message can arrive both live and in history,
   so drop repeats by `id`. If a moderator has [cleared chat](#moderation), the
   reply also has `cleared_ms`, when, and leaves out every message from before
   then; remove any still on screen. `room` is
   `{"slow_seconds", "hold_links", "user_id", "moderator", "banned", "timeout_ms", "slow_wait_ms", "followers_only", "followers_seconds", "following", "followed_ms", "emote_only", "delay_seconds", "vip"}`:
   slow mode and the link rule, the caller's account ID (empty for a guest) to
   match live `timeout`, `ban` and `unban` actions with, whether the caller is a
   moderator, and how long the caller's time-out and slow-mode wait have left,
   in milliseconds from the reply, as the client's clock may differ. The last
   four are [followers-only chat](#followers-only-chat): whether it is on, how
   long a viewer must have followed, whether the caller counts as following, and
   how many milliseconds ago they followed (0 when that does not matter).
   `emote_only` is [emote-only chat](#emote-only-chat), `delay_seconds` the
   [chat delay](#chat-delay), and `vip` whether the caller is one of the
   channel's [VIPs](#vips). `room` also has `warning` while the caller has a
   [warning](#private-warnings) to acknowledge.
4. Send with `chat:send` and `{"channel": "chat:test.hang", "text": "hi"}`. Text
   is one line of 1 to 500 characters. The reply is the stored message; show it
   from there, as a busy channel's batch may leave it out. To
   [reply](#replies) to a message, add `"reply_to": "<its id>"`. If the reply has
   `"pending": true`, the message waits for review and nobody else has it yet.
   Clients cannot publish to a channel directly.
   With a [chat delay](#chat-delay) on, the reply's `release_at_ms` is when the
   others get it.
5. To play chat back beside a recording, call `chat:replay` with
   `{"channel": "chat:test.hang", "from_ms": …, "to_ms": …}` (Unix
   milliseconds, at most 48 hours apart). Anyone may call it, without
   subscribing. The reply is `{"messages": [...], "next": N}`: up to 1,000
   messages received in that time, in the order they were logged, without
   deleted ones. While `next` is there, call again with `"after": N` for the rest.
   See [Replay](#replay).
6. To show a user's card, call `chat:card` with `{"channel": "chat:test.hang",
   "user_id": …}`, or with `"name"` instead for a mention, which matches in any
   letter case. Anyone may call it. The reply is `{"user_id", "messages"}`: the
   user's latest 20 messages in the channel from the past 24 hours, newest
   first, and the account they came from, empty if none was found. It leaves out
   deleted and held messages. The service keeps each user's latest 40 in each
   channel apart for cards, so a call costs the same however busy the other
   channels are. It has the same rate
   limit as sending, counted apart: per account, and for a guest per
   connection. Over it, the call gets 429. `chat:user` is for moderators and
   stays as it is.

A publication on the channel has a `type`: `batch`, or a
[moderator's action](#moderation). A batch:

```json
{ "type": "batch", "channel": "chat:test.hang", "messages": [ … ], "dropped": 0 }
```

`messages` are oldest first, and may be empty; `dropped` is how many messages
were left out of this batch. A message, in a batch, in history and in the reply
to `chat:send`:

```json
{
  "id": "KNLBV4WQGEHL2Q6KJZ2M3SGE5Q",
  "channel": "chat:test.hang",
  "user_id": "0b7f6a52-4f0e-4f8e-9d3c-1f2a7c9d8e10",
  "user": "ann",
  "text": "hi",
  "color": "teal",
  "badges": ["moderator"],
  "received_at_ms": 1796431475952,
  "reply": { "id": "7QF3C6V2WJ5XKAH4D9MZPT2YRB", "user": "bob", "text": "who is here?" }
}
```

The chat service stamps `color` and `badges` on every message. `color` is the
name of the sender's name colour, picked from their account ID, so it is the same
on every page: `red`, `orange`, `gold`, `green`, `teal`, `cyan`, `blue`,
`indigo`, `purple` or `pink`. It is a name, not a value, because no one value
reads on both light and dark backgrounds; each theme in
[zaal.css](../../web/src/styles/zaal.css) has its own `--name-<color>`, at least
4.5:1 on the chat's backgrounds. `badges` is the sender's role in their chat token
when they sent it, `["streamer"]`, `["moderator"]` or `["admin"]`, or `[]`.
Messages logged before chat stamped these come back from history and replay with
their colour and no badges.

`received_at_ms` is when the chat service received the message, in Unix
milliseconds. A held message keeps it when a moderator approves it. The watch page shows
live messages as they arrive and replays chat against the picture by this time when the
viewer is behind live ([web/chat](../../web/chat/README.md#live-and-replay)).

A refused call gets an error that only the caller sees, with a reason to show:

| Code | Why |
|---|---|
| 400 | Invalid channel, text or argument |
| 401 | Guests cannot send |
| 403 | Only moderators can do that |
| 404 | No such message is waiting for review; or the message a reply answers is unknown, deleted or in another channel |
| 415 | Emote-only chat: the message holds more than emotes and emoji |
| 422 | The message contains a blocked term |
| 425 | Banned from the channel |
| 426 | Timed out. The message gives the remaining wait |
| 427 | The caller must follow the channel |
| 428 | The caller followed too recently. The message gives the remaining wait |
| 429 | Rate limit or slow mode; the reason says how long to wait |
| 430 | Channel screening deleted the message or timed out its sender |
| 432 | The channel asks for a confirmed email address; see [Confirmed email](#confirmed-email) |

Use the Centrifugo RPC error `code` to update the composer. The `message` is for display.
Roll out the web client first. It also recognizes older servers that used 423 for both
moderation restrictions and 424 for both follow restrictions. Older clients show the
new errors as generic send failures until refreshed.

## Replies

A message sent with `reply_to` carries `reply`: the other message's `id`, its
sender's name (`user`) and the first 80 characters of its `text`, with `…` after
them if there was more. Other messages have no `reply`. The chat service takes
these from its [replay log](#replay), not from the client, so any message of the
channel from the past 30 days can be answered, however many came after it. A
message that is deleted or still held for review cannot.

A reply stores its own copy of the quote. Once the message is deleted, history
and replay give the quote an empty `text`, and clients empty the quotes on their
screens. The copies stay in the logs until the replies themselves age out or are
deleted.

## Replay

Every message is also logged in the JetStream stream `CHAT_REPLAY`, on its own
subject (`chatreplay.<stream>.<id>`), for 30 days (`ReplayAge`) up to 4 GiB; the
oldest go first. The [VOD page](../../web/chat/README.md#beside-a-recording)
reads a recording's stretch of it with `chat:replay`. Deleting a message erases
it here too, found by its subject, so the channel need not be read. A message
held for review is logged when a moderator approves it, with its first
`received_at_ms`: a replay finds it if the approval came within an hour of the
end of the stretch asked for. Rejected messages are never logged.

A message is published even if its replay copy fails. JetStream keeps an entry
in memory for each subject, so a busy month costs some memory in nats-server;
this was not measured.

## Batching and sampling

The chat service publishes a channel's new messages as one batch every 150 ms
while there are any (`CHAT_BATCH_INTERVAL`), so each client gets at most that
many publications however busy the channel is.

A channel delivers up to 30 messages a second live (`CHAT_BATCH_RATE`), and up
to 30 at once after a quiet second. Over that, each batch carries a random
sample, in order, and the count of the rest in `dropped`. Everyone gets the same
sample. Left-out messages are logged like any other, so history has them, and
moderators' actions are never batched or dropped.

Batching and sampling happen in the chat service, before NATS, so every gateway
passes on the same batches with the same sample.

## Several gateways

A channel's viewers can be spread over any number of gateways. Each one with a
viewer in the channel subscribes to the channel's NATS subject and sends what
arrives there to its own connections. The chat service checks, batches, samples
and publishes a message once however many gateways there are, and the same goes
for a deletion, time-out or ban. A gateway keeps nothing but its connections: it
needs no list of the others, and one that starts joins in with its first viewer.

`CHAT_GATEWAYS=3 make chat` runs three. The web app takes one address, so in
development the others are for a second client, such as another web app with its
own `VITE_CHAT_URL`. In production the web front spreads connections over the
gateways ([deploy/tv](../tv/README.md#more-chat-gateways)).

What depends on the gateway a viewer is on, and what does not:

- Rate limits, slow mode, sampling and spam windows are in the chat service, so
  using two gateways does not get around them.
- The gateways check tokens with the same secret, and ask the chat service about
  `mods:` channels, so any of them can take any connection.
- A ban stops a user from sending. It does not close their connections, so no
  gateway has to be told.
- Viewer counts come from the player's heartbeats to controld, not from chat.
- For gateways that are not on the production server, see
  [below](#gateways-on-other-servers).
- IP bans, which are off, send every chat connection through controld to the one
  gateway in `IP_BAN_GATEWAY`. With them on, further gateways get no viewers.

### When a gateway stops

Its viewers reconnect to the others and ask for `chat:history`, which brings what
they missed. Two things keep that from being a stampede:

- The web client waits a random 2 to 4 seconds before its first attempt, and up
  to 20 seconds after more failures. If the history call fails, it asks again
  after a random wait that grows the same way.
- The chat service reads a channel's history from JetStream once for all the
  calls that are waiting for it. A call never gets a read that began before the
  call arrived, so it cannot miss a message or a deletion that came earlier. What
  differs by person, such as their own held messages, is worked out for each.

Without the second, the loss of a gateway with 16,665 viewers made each of them
read JetStream, 64,255 history calls failed, and so did 362 of the 1,500 messages
sent in those 30 seconds ([measurements](#measurements)).

### One chat service

There is one chat service however many gateways there are. Its work follows
messages and calls, not connections. It must stay one for now, because it keeps
these in memory: a channel's waiting batch and its sampling rate, messages
waiting out the [chat delay](#chat-delay), and the counts behind the rate limit,
slow mode and spam checks. With two services, a deletion could miss a message
waiting in the other one, and a channel could deliver twice the rate. A second
one needs every call about a channel to go to the same service, and the per-user
rate limit, which covers all channels, to be shared.

## Gateways on other servers

A gateway can run on a rented server, and viewers connect to it directly instead of
through the production server's front. Each server adds the connections and the bandwidth
of one machine. This is **off by default**: without the two commands below, nothing
listens for such gateways and every page connects as before.

```
page ── wss, port 443 ──► Centrifugo on the rented server
                              │ 127.0.0.1:4768, 4769
                              │ SSH tunnel, opened from the production server
                              ▼
                          NATS (second listener) and the chat service (second listener)
```

```sh
sudo deploy/chat/remote-home.sh on                           # once, at home
deploy/chat/remote.sh deploy chat-1 chat-1.example.com       # over SSH, as root@<host>
deploy/chat/remote.sh use chat-1                             # send viewers there; `use chat-1 0` makes it a spare
deploy/chat/remote.sh status chat-1
deploy/chat/remote.sh revoke chat-1                          # cut it off now, reachable or not
deploy/chat/remote.sh uninstall chat-1                       # revoke, and remove everything from the server
sudo deploy/chat/remote-home.sh off
```

Run them from the repository root on the production server, as a user who can use `sudo`,
after `deploy/tv/install.sh`. `on` and `off` restart NATS, the chat service and controld,
so chat pauses for some seconds; streams go on. `use`, `revoke` and `uninstall` restart
controld only. Running `deploy` again upgrades the gateway, and restarts it only if
something changed. `deploy/tv/install.sh` leaves it on; run `on` again after an upgrade,
which may change NATS's second listener, and `deploy` for each server. After an `off`, the
keys and the list stay for the next `on`.

### What a rented server can do

It is treated as a server that may be taken over. It holds public keys and its own TLS
certificate, and no secret of the site.

- **The link.** Home connects to the server over SSH, so nothing at home listens to the
  internet, and the server has no login for home. Its SSH server lets the tunnel's user
  listen on two loopback ports and do nothing else. Each server has its own tunnel,
  `switch-tv-chat-link@<id>`; stopping that one cuts off that server alone.
- **NATS.** The tunnel ends at a second listener whose only user may subscribe to `chat.>`
  and `personal.>` ([nats-remote.conf](../tv/nats-remote.conf)). It has no JetStream, hears
  neither `mods.>` nor `events.>`, and what it publishes reaches nobody.
- **The chat service** has a second listener for these gateways ([remote.go](../../control/chat/remote.go)).
  It does not believe what the gateway says about who is calling. Each call has to carry a
  proof that controld signed, which names the account and one channel; a call without one
  is a guest's. It takes no moderation there at all.
- **Tokens.** controld signs these viewers' tokens with an Ed25519 key, and the server
  gets the public half. The gateways at home still use `CHAT_TOKEN_SECRET`, unchanged, so
  tokens issued before `on` keep working and a token from a rented server is worth nothing
  at home.

Whoever takes over a server can read public chat, see which account is warned in which
channel ([without the reason](#private-warnings)), show false messages to the viewers connected to it, and act as those of them who are signed in, in the channel they are
watching. They cannot moderate or read what waits for review. After `revoke` this lasts at
most 6 minutes. The tunnel closes at once, but the viewers' tokens work on other rented
gateways until they end, and pages the server keeps connected leave when they next ask
controld.

### Who goes there

The page asks controld's `GET /api/chat/gateways` when it opens a channel's chat. The
answer lists the gateways that are up, in a random order weighted by `use`, and a token.
The page connects to the first, and goes on to the next when it loses one. After the last
comes home, which always works.

These stay at home: site moderators and admins, a channel's streamer and its moderators,
the OBS overlay, the desks, and the replay beside a recording. So does everyone while
controld does not answer within 3 seconds, and everyone while
[IP bans](#several-gateways) are on, because that check needs controld in front of the
gateway. A page that starts at home stays there until it is reloaded. A page that starts
elsewhere asks again every 4 to 6 minutes, which brings it back to a gateway that
recovered and takes it off one that was revoked but keeps the connection open.

### When a gateway is lost

Its viewers are in chat again within 10 seconds:

| What happens | How a page learns of it | Then |
|---|---|---|
| The gateway stops or crashes | The connection closes | It waits 1.5 to 3 s, connects to the next gateway and reads the history |
| The server vanishes | No ping for 5 s; they come every 3 s | The same |
| The tunnel ends or hangs | [gateway.sh](remote/gateway.sh) stops the gateway after 4 s without an answer from home, as its viewers would otherwise sit in a chat where nothing happens | The same |

controld asks each gateway every 5 seconds. Two failures in a row take it off the list, and
three answers put it back. `switchtv_chat_gateway_healthy` is 0 meanwhile.

If home itself is down, so is all chat, and these gateways stop too. A tunnel that breaks
for less than 4 seconds closes no connection, and the messages sent in that time are
missing for those viewers until the next history. The same happens at home when NATS
restarts.

### Measured

[remote.e2e.mjs](remote.e2e.mjs) runs the scripts on two fresh virtual machines with
Debian's cloud image, one as home, with Pebble in place of Let's Encrypt. CI does not run
it; its first lines say how. On 2026-12-23, at a load average of 28 to 71 on 24 threads,
all of it passed:

| Step | Result |
|---|---|
| `on` | viewers at home join and chat as before |
| Fresh machine to a gateway that answers | 25 s |
| The same command again | no restart, nobody rejoined |
| Gateway crashes / tunnel ends / tunnel hangs / server vanishes | back in chat after 3.1 / 6.6 / 7.1 / 7.8 s |
| `revoke` | back after 7.3 s, and viewers at home untouched |
| Renewed certificate, reboot | served, and up again by itself |
| `uninstall` | no file, user, unit or firewall rule left |

A second test had one gateway on a second physical machine, reached through a VPN, one on
the first machine that used the same two listeners, and one at home. 300 viewers
used the web page's own client: 169 went to the second machine and 131 to the other. 22
more were at home, a streamer and a moderator among them. In 30 seconds of chat with a
deletion, a time-out and slow mode, all 322 received the same 204 publications in the same
order, and then read the same history. The delay from sending to receiving had a 99th
percentile of 159 ms on the second machine and 153 ms at home. Then the second machine's
gateway was lost while chat went on:

| Lost | Viewers | Back in chat p50 / p99 / last | Load average |
|---|---|---|---|
| Gateway killed | 169 | 2.5 / 3.1 / 3.1 s | 20 |
| Tunnel ended | 157 | 6.0 / 6.9 / 6.9 s | 70 |
| Tunnel hung | 149 | 6.5 / 8.5 / 8.7 s | 49 |
| Gateway hung | 152 | 7.2 / 7.9 / 7.9 s | 31 |
| This gateway and the other one | 300 | 3.6 / 7.1 / 7.2 s | 23 |

None of them missed a message, and nobody on the other gateway was moved. In the last row
the killed gateway was back after a second or two, so half of the viewers returned to it and
half went home. An earlier run with 100 viewers had 9.1 s as its slowest, for a tunnel that
hung. At 8 messages a second a viewer who is away for more than 6 seconds misses some, as
[history](#client-protocol) holds 50.

Not measured: thousands of viewers rejoining through a tunnel at once, a server far away,
and any server outside the homelab. The [measurements](#measurements) above are for
gateways at home.

### Add one

1. Rent an x86-64 server with Debian 13 and your SSH key for root. A gateway with 10,000
   viewers in one busy channel takes about 1.2 threads, 0.35 GB and 0.54 Gbit/s
   ([measurements](#measurements)), and TLS on top, which was not measured.
2. If the provider has a firewall of its own, open TCP 22, 80 and 443.
3. Point a DNS name at the server, with an AAAA record if it has IPv6. In Cloudflare set it
   to **DNS only**. Pages connect to this name, so it stays public.
4. `ssh root@<host> true` once, to accept the server's key. Then `remote-home.sh on` if it
   is not on yet, and `remote.sh deploy <id> <host>`. It ends with the gateway's address.
5. `remote.sh use <id>`. Open a live channel signed out, and look for that address among
   the page's WebSocket connections.
6. After a day, look at `remote.sh status <id>`, and at `switchtv_chat_gateway_healthy` in
   controld's metrics.

A server takes 40,000 viewers at most, and 1,000 connections from one address;
`CONNECTION_LIMIT` and [chat.nft](remote/chat.nft) set these. Its metrics are on its own
loopback, port 9105. A server cannot be a relay too, because both need port 443.

## Moderation

Accounts with the `moderator` or `admin` role can act in every channel. Each
call takes the `channel`; the reply is the action, which is also published on the
channel.

| Call | Other arguments | Effect | Published `type` and fields |
|---|---|---|---|
| `chat:delete` | `id`, optionally `user_id` | Removes the message from screens and history, and erases it from the channel's log and the user's | `delete`, `id`, and `user_id` if the service found the message |
| `chat:timeout` | `user_id`, `seconds` (1 to 1209600) | The user cannot send in the channel until then, and their earlier messages leave screens and history | `timeout`, `user_id`, `until_ms` |
| `chat:ban` | `user_id` | The user cannot send in the channel, and their earlier messages leave screens and history | `ban`, `user_id` |
| `chat:unban` | `user_id` | Lifts a ban and a time-out | `unban`, `user_id` |
| `chat:slow` | `seconds` (0 to 600; 0 is off) | Everyone but moderators waits that long between messages in the channel | `slow`, `slow_seconds` |
| `chat:links` | `hold` (`true` or `false`) | Holds, or stops holding, messages with links for review | `links`, `hold_links` |
| `chat:emoteonly` | `on` (`true` or `false`) | Lets messages hold only the channel's emotes and emoji, or words again; see [Emote-only chat](#emote-only-chat) | `emoteonly`, `emote_only` |
| `chat:followers` | `on` (`true` or `false`), `seconds` (0 to 7776000; 0 is any follower) | Only followers who followed at least that long ago can send; see [Followers-only chat](#followers-only-chat) | `followers`, `followers_only`, and `followers_seconds` while on |
| `chat:delay` | `seconds` (0, 2, 4 or 6; 0 is off) | Viewers' messages reach other viewers that much later; see [Chat delay](#chat-delay) | `delay`, `delay_seconds` |
| `chat:approve` | `id` | Sends a held message to everyone | `approve`, `id`, `user_id` |
| `chat:reject` | `id` | Drops a held message; history lists it as deleted | `reject`, `id`, `user_id` |
| `chat:clear` | none | Clears chat: every message received until then leaves screens and history | `clear`, `by` (the moderator's display name) |

Every action has `channel` and `at_ms` too. Each one is written to the
[audit log](#audit-log) and to the service's log, with the moderator's and the
user's account IDs.

A deletion finds the message's user in the channel's log. For a message the
channel's log no longer holds, `user_id` lets it find the user's copy; the
[console](#moderator-console) always sends it.

A time-out or ban removes the messages the user sent before it, as a deletion
does, without erasing them. History leaves them out and lists their IDs as
deleted. On a `timeout` or `ban`, a client removes the messages it shows or
still holds whose `user_id` matches and whose `received_at_ms` is at or before
the action's `at_ms`. The user's own log and the replay beside recordings keep
them, so moderators can still read them. Unbanning, or the time-out ending,
does not bring them back.

Clearing chat does the same for everyone's messages. On a `clear`, a client
removes every message it shows or still holds whose `received_at_ms` is at or
before the action's `at_ms`, and says chat was cleared: by `by` to moderators,
and by "a moderator" to everyone else. History leaves those messages out
without listing them and gives the time as `cleared_ms`, so a client that missed
the action removes them too. Each user's log and the replay keep them.

Limits, in the order a message meets them:

1. **Per-user rate limit**, across all channels and connections, for every role.
   An attempt it refuses is not counted.
2. **Ban or time-out** in the channel.
3. **Followers-only chat**, which the streamer, moderators and admins skip.
4. **Emote-only chat**, which the streamer, moderators and admins skip.
5. **Blocklist**, for every role. A term matches whole words, ignoring case,
   punctuation, full-width and other compatibility letters, and invisible
   characters. Look-alike letters from other alphabets get past it.
6. **Slow mode**, which moderators skip.
7. **Channel screening** checks blocked terms, links, then capitals. The first
   enforcing match wins. Moderators and admins skip this step and the next.
8. **Review** checks the moderator link rule, then the classifier. See
   [Held for review](#held-for-review).

Bans, time-outs, slow mode, followers-only chat, emote-only chat and the chat delay are kept in
NATS and survive restarts. The rate
limit and the last send times for slow mode are kept in the memory of the
[one chat service](#one-chat-service).

A deleted message is erased from the logs, and clients remove it, but whoever
received it may keep a copy.

### Chat delay

`chat:delay` holds viewers' messages for 2, 4 or 6 seconds before other viewers
get them, so that a moderator can delete one first. A message deleted, or
removed by a time-out, ban or clear, while it waits is never published and is
erased from replay and cards. Its sender sees it at once, from the reply to
`chat:send` and from `chat:history`, and then sees a deletion like any other.

The streamer, moderators and admins are not delayed, and they read ahead of the
delay: besides `chat:<stream>` they subscribe to `mods:<stream>`, which brings
each waiting message as a `batch` as soon as it is sent. It arrives again on the
channel when it is due, so drop repeats by `id`. The gateway asks the chat
service (`POST /centrifugo/subscribe`) who may subscribe, and asks again every
minute (`/centrifugo/sub_refresh`), so a moderator who loses the role stops
reading ahead.

A message carries `release_at_ms` while the delay applies to it. Until then
`chat:history` gives it only to its sender and to those who moderate the
channel, and `chat:replay` and `chat:card` leave it out for everyone. A reply to
a waiting message waits as long as the message it quotes. Bot replies and timers
are delayed like viewers' messages; a held message is not delayed again once
approved. Changing the delay does not move messages already waiting.

Waiting messages are queued in the chat service's memory. A restart drops them
from the screens of viewers who were already there; history has them once they
are due.

### Followers-only chat

`chat:followers` lets only the channel's followers send, and with `seconds`
only those who followed at least that long ago, up to 90 days. The streamer,
whose name is the stream's (`alice` for `alice.hang`), moderators and admins
send anyway; guests cannot. A channel whose stream is not `<name>.hang` has no
streamer to follow, so the call refuses it.

The chat service asks controld's internal API,
`GET /internal/follows/<channel>/<user ID>`, when a viewer sends or joins
([control/README.md](../../control/README.md)). A follow it finds is trusted
for a minute, so an unfollow counts within a minute; one it does not find is
asked again each time, so a new follow counts at once. If controld cannot be
reached, sending is refused with an error, and history reads the caller as
following, so chat still loads.

When a moderator turns the mode on, viewers already in the channel are not
told whether they follow; their next send says. Joining again reads it.

### Emote-only chat

`chat:emoteonly` with `"on": true` lets a message hold only the channel's emote
codes, emoji, `:shortcode:`s and spaces; anything else is refused with 415. The
streamer, moderators and admins send anyway. Emote codes match as written, in
the same letter case. Any `:name:` passes, as which names are emoji is the web
chat's catalogue, not the service's.

The service asks controld's internal API, `GET /internal/emotes/<channel>`, for
the channel's codes and trusts the answer for a minute, so a new emote counts
within a minute. If controld cannot be reached it uses the codes it last had,
or none, so emoji still pass.

### Moderation settings

The producer desk's **Moderation settings** section (`/desk#mod-settings`,
[ModerationSettings.tsx](../../web/src/components/ModerationSettings.tsx)) holds every setting of
who can chat and what happens to messages, on three cards:

| Card | Settings |
| --- | --- |
| Who can chat | Followers-only, confirmed email, slow mode |
| Message filtering | Emote-only chat, hold links, blocked and permitted terms, the link and capitals rules, spam limits, the message test |
| Channel protection | Automatic raid mode and its duration, chat delay, who may raid you |

Each card says in one line what is on, and Default when it is as a new channel has it. The Relaxed,
Default and Strict presets and each card's **Set to default** list what they would change before
they change it. None of them touches the blocked or permitted terms, moderators, VIPs or bans, and
none starts raid mode. The cards store nothing of their own: each value is read from and saved
through the calls below, so the audit log records them as before. When one of several calls fails,
the page names what was saved and what was not. The preset values are in
[moderation-settings.ts](../../web/src/moderation-settings.ts).

A moderator finds the chat modes (followers-only, slow mode, emote-only, hold links and chat delay)
on the same cards in the [moderator console](#moderator-console).

The chat column's settings menu keeps its own controls for those modes, so a moderator can change one
without leaving a live stream. Both read and set the same room, so neither can be out of date.

### Channel screening

Streamers set these rules on the [Moderation settings](#moderation-settings) cards.
Only the streamer whose name owns the channel can read or replace its rules.
Call `chat:screening` with `channel` to read them. Include `rules` to replace
them in the channel's NATS state. The response is the saved rules object.

```json
{"channel":"chat:alice.hang","rules":{"terms":["free coins"],"blocked":"hold","links":"delete","capitals":"timeout"}}
```

Each action defaults to off (`""`). Terms use the global blocklist's word
matching, with up to 50 phrases of 128 bytes each.

`permitted` lists up to 500 words or phrases of 100 bytes each that the blocked
terms rule lets through, matched the same way. A permitted term excuses only the
words it spans: with `shot` blocked and `moon shot` permitted, "moon shot" passes
and "moon shot, then a shot" does not. It does not override chatd's own
blocklist, phrase nukes or the other screening rules.

Links use the detector
below. Capitals requires at least ten uppercase or lowercase letters, of
which at least 80% are uppercase. Hold sends the message to review. Delete
and timeout refuse it with 430 before fan-out and publish the usual moderation
event. A timeout lasts ten minutes. The audit log attributes these actions
to Channel rules and records settings changes under the owner's name.

`chat:screentest` with `channel` and `text` answers what the saved rules would do
to a viewer's message: `action` (empty when it would pass), the `rule` that
matched and any `logged` log-only matches. Only the owner can call it. It sends,
records and counts nothing. It leaves out the rate and repeat limits, which
depend on earlier messages, and everything outside these rules: chatd's
blocklist, `chat:links` and the classifier. The Message filtering card has a
**Test a message** field for it.

### Confirmed email

The screening rules' `verified` field asks some chatters to have confirmed
their email address before they send: `{"who":""}` (off, the default),
`{"who":"all"}`, `{"who":"new","days":7}` (accounts younger than 1 to 90
days) or `{"who":"first"}` (anyone with no message admitted in this channel
before). The channel's streamer, its moderators and [VIPs](#vips), and platform
moderators and admins are never asked. A refused sender gets 432 with one of these reasons,
and the chat panel adds a link to the account page, which sends a new link:

- "this channel asks chatters to confirm their email address first"
- "this channel asks accounts under 7 days old to confirm their email address first"
- "this channel asks new chatters to confirm their email address before their first message"

Chatd learns whether the address is confirmed, and the account's age, from
the same controld check that grants channel moderators, on each send. If that
check fails, the sender gets 429, "could not check your email address; try
again in a moment". Without controld the rule does nothing.

For `first`, chatd keeps a `chatted.<stream>.<user>` key in its state bucket
for each account's first admitted message in each channel, whatever the rule.
Keys start with this release, so everyone counts as new in every channel
until they send once. A held message that a moderator approves does not
count; the sender's next admitted message does.

Every way to sign in requires a confirmed address today, and has since
accounts began, so the rule refuses nobody yet. It matters if sign-up ever lets
people in before they confirm.

### Held for review

A message is held instead of sent when:

- a channel screening rule chooses hold, or
- the channel holds links (`chat:links`) and the message has one: a URL, a
  `www.` address, a host name that ends in a common top-level domain, such as
  `example.com`, or one spaced out as `example . com` or `example dot com`.
  Full-width letters and invisible characters do not hide a link. Both lists of
  domains are in [review.go](../../control/chat/review.go). A host name with
  another ending, or spaced on one side only (`example .com`), gets past;
  phrases such as "the dot com boom" are held.
- a classifier scores it above the hold score. The chat service takes any Go
  value with a `Score(ctx, message)` method (`chat.Config.Classifier`); chatd
  runs without one. If the classifier returns an error, or no score within the
  timeout (200 ms by default), the message is sent, and
  `switchtv_chat_classified_total{result="failed"}` counts it. The hold score is
  0.8 by default.

The sender gets the message back with `"pending": true`, and in the `pending`
list of `chat:history` until a moderator decides. Nobody else gets it, live or in
history, and it is not in the sender's messages that `chat:user` lists.
`chat:delete` on a held message takes it out of the queue and the sender's
pending list.

A held message waits in the key-value bucket `CHAT_PENDING` for up to 24 hours,
then is dropped. When a moderator approves it, it goes out in the next batch
with its original `received_at_ms`, so clients place it where it was sent. The
watch page shows it at once, as the video has passed that time. When a
moderator rejects it, the service records it as deleted and publishes `reject`;
the sender's screen drops it. Only one decision counts: a second moderator gets
404. Both decisions go to the audit log, against the sender.

## Moderator console

`/moderate?broadcast=NAME` is the moderators' page for one stream's chat
([web/src/components/Moderate.tsx](../../web/src/components/Moderate.tsx)). It shows the channel's
messages as they arrive, without holding them for the video. Each message has a
Delete button, and its sender's name opens that user's recent messages and the
actions against them, with Time out, Ban and Unban for this channel. The
[Moderation settings](#moderation-settings) cards set the chat modes. Messages held for review are listed
with Approve and Reject; the list is read every 3 seconds, because viewers are
not told that a message was held. Admins also see the audit log, newest first,
with an Older button.

The producer desk's Review and appeals section (`/desk#review`,
[DeskModeration.tsx](../../web/src/components/DeskModeration.tsx)) gives a streamer the held
queue with Approve and Reject, the card of anyone in it and the appeal inbox, through the same
calls. It also lists moderator actions, filtered by deletes, timeouts, bans, mode changes or
warnings. Streamers may not call `chat:audit`, so that list holds only what the desk has seen
since it opened: actions published on the channel, its own calls and the history of anyone
opened. A published action does not say who took it. Warnings are not published, so they show
only from a chatter's history.

The chat column on the watch page and the pop-out chat gives moderators the same calls
(delete on each message; time out, ban and unban in a user's card), see
[web/chat](../../web/chat/README.md#moderating-from-the-chat-column).

The page asks controld for the signed-in user's role. The chat service checks
the role again on every call. The [Triage tab](../../control/README.md#triage-submitted-links)
also accepts helpers with the channel's review permission. That permission
grants no chat or watch log access.

| Call | Arguments | Who | Reply |
|---|---|---|---|
| `chat:pending` | none | moderators and admins | `messages`: the channel's held messages, oldest first, each with `reason` (`blocked term`, `link`, `capitals` or `classifier`) and `score` if the classifier held it; `hold_links`: whether the link rule is on |
| `chat:user` | `user_id` | moderators and admins | `user_id`; `messages`: the user's last 50 in any channel from the past 24 hours, newest first; `actions`: the last 50 actions against them, newest first |
| `chat:audit` | `before`, optional | admins | `actions`: 100 entries of the audit log, newest first, all older than `before` if given; `before`: the value for the next older page, missing on the last |
| `chat:activity` | `channel`; `kind` and `before`, optional | the channel's owner and admins | the same shape as `chat:audit`, holding only that channel's entries; see [Channel activity](#channel-activity) |
| `chat:figures` | `channel`, `from_ms`, `to_ms` | the channel's owner and admins | `total`, `moderators` and `automatic`: counts of `deleted`, `warns`, `timeouts`, `bans`, `terms` and `settings`; `kept_from_ms`; `counted_from_ms` when partial; `terms_uncounted` when an older rule change has no term count; see [Moderation figures](#moderation-figures) |

### Audit log

Every moderator action is an entry in the JetStream stream `CHAT_AUDIT`: the
action's fields as published, `moderator_id` and `moderator` (who), `at_ms`
(when), `user` (the target's display name, if the service has a message of
theirs) and `seq`, its place in the log. Entries are kept for a year, up to
1 GiB; the oldest go first. The action happens before its entry is written: if
writing fails, the moderator gets an error and the service's log still has the
action.

Each user's messages are copied to the stream `CHAT_USERS` (50 per user, 24
hours), which `chat:user` reads, and to `CHAT_CARDS` (40 per user and channel,
24 hours), which `chat:card` reads. A message is published even if a copy fails.

### Channel activity

A streamer reads their own channel's entries in the producer desk's **Activity log**
section (`/desk#activity-log`), filtered by `kind`: `channel` (title, category, tags
and mature flag), `moderation`, `roles`, `points` (polls and points) or
`giveaways`. Actions by moderators, deck helpers, platform moderators, admins and
the channel's screening rules are included, with their names, the target's name
and the text of a moderator's note. Viewers' reports, rules that only logged a
match and automation posts are left out, as is any kind of entry not listed in
`activityKinds` (`control/chat/audit.go`).

Chatd asks controld on each call whether the caller owns the channel. It reads
the shared log backwards, at most 1,000 entries a call, so a page can be short or
empty and still have a `before` for older ones.

### Moderation figures

Above the log, the same section counts the moderation of one finished stream or of
the last day, week, month, quarter or year, in all and for each person. The
figures are added up from the audit log on each call (`control/chat/figures.go`),
and the same people may read them. Nothing extra is stored.

| Figure | Entries counted |
| --- | --- |
| Messages deleted | `delete`, one for each message, including those a term removal (`nuke`) or a screening rule deleted |
| Warnings | `warn` |
| Time-outs | `timeout` |
| Bans | `ban` |
| Terms added | the `terms_added` number of each `screening` entry |
| Setting changes | `channel_info`, `slow`, `links`, `followers`, `emoteonly`, `delay`, `screening` and `raidmode` (turning it on and off each count) |

`unban` and every other kind count for nothing. What screening rules and raid mode
did by themselves is under **Automatic**, not under a person.

Saving screening rules puts in its `screening` entry how many terms were added: the
terms in the new blocked or permitted list that the same list did not hold before,
compared as the blocklist compares them, so a change of case, spacing or
punctuation adds nothing. The entry holds the number only, never a term. Entries
from before this have no number, and the panel says so when its range holds one.

The log keeps entries for a year and up to 1 GiB, oldest dropped first, and every
channel shares it. One call reads at most 10,000 entries, for at most two seconds,
newest first from the end of the range. The panel says when a count is partial and
when the range is older than the log, instead of showing zeros.

## Load test

```sh
make load-chat
```

It runs the pinned nats-server, the chat service and two gateways, connects
1,000 guests and 100 accounts that send to one channel, sends 50 messages a
second for a minute with the default limits, and times each delivery from the
sender's call to each guest's receipt. It fails if the 99th percentile is over
500 ms, if a guest's delivered and dropped counts do not add up to what was sent,
if two guests received different streams, or if a connection was lost. It also
prints the gateways' memory and processor time, and the bytes each connection
received. It uses the same ports as the tests (`CHAT_TEST_PORT`).

| Variable | Meaning | Default |
|---|---|---|
| `CHAT_LOAD_CONNECTIONS` | Connections in the channel, besides the senders | `1000` |
| `CHAT_LOAD_GATEWAYS` | Gateways they are spread over | `2` |
| `CHAT_LOAD_RATE`, `CHAT_LOAD_SECONDS` | Messages a second, and for how long | `50`, `60` |
| `CHAT_LOAD_JOIN_RATE` | Connections opened a second | `2000` |
| `CHAT_LOAD_SIGNED_IN` | How many of them have an account; each also gets its [account's own channel](#private-warnings), as a signed-in page does | `0` |
| `CHAT_LOAD_KILL` | Set to kill one gateway afterwards, while messages go on, and time its connections' return | unset |
| `CHAT_LOAD_REPORT` | A file for what `CHAT_LOAD_KILL` measured, as JSON, for [`make chaos`](../../tools/chaos/README.md) | unset |
| `CHAT_LOAD_MIN_DELAY_MS` | The reconnecting client's shortest wait; the web client uses 2000 | `500` |
| `CHAT_LOAD_HOSTS` | Other machines that hold part of the connections: `"<ssh host>=<connections> ..."`. The rest are on this one | none |
| `CHAT_LOAD_LISTEN` | The address the gateways listen on. Other machines must reach it | `127.0.0.1` |
| `CHAT_LOAD_FRONT` | Puts the web front of [deploy/tv](../tv/README.md#more-chat-gateways) between the viewers and the gateways, with this many open files allowed. Needs `CADDY_BIN` | unset: they connect to the gateways |
| `CHAT_LOAD_OUT` | A JSON file for the result, which [verdict.mjs](../../tools/load/verdict.mjs) reads | none |
| `CHAT_LOAD_DIR` | Folder on the other machines for the client program, which the test removes again | `/tmp` |

The test's clients are [chatcrowd](../../control/chat/cmd/chatcrowd), which holds
tens of thousands of WebSockets in one process and reads only the counts it needs
from each frame. On another machine it is copied over SSH and needs nothing
installed there but Linux on the same processor type. Clocks need not agree: the
test measures the difference and prints how well it knows it. With several
machines it also prints the result of each. For a larger run:

- A machine has about 28,000 ports for connections to one gateway address, so
  three gateways take at most 84,000 from each client machine.
- Every connection takes a file descriptor at each end. Raise `ulimit -n` for the
  test and for SSH sessions on the other machines above the number each holds.
- Give the test time: `-timeout` of `go test` is 10 minutes unless set.

### Measurements

Taken on 2026-12-23: 50,000 guests in one channel on three gateways, 50 messages
a second for a minute, then 30 more seconds in which one gateway is killed.
Everything ran on one machine with 24 hardware threads, limited to 12 of them,
**while other work ran on it**, which is why its load average is in the table.
Delivery is timed from the sender's call to the viewer's receipt.

| Run | Load average | Delivery p50 / p95 / p99 | Back in chat p50 / p99 | History calls failed | Messages not sent, of 1,500 |
|---|---|---|---|---|---|
| Quiet machine | 19–33 | 120 / 199 / **219 ms** | 3.1 / 5.1 s | 0 | 0 |
| Busy, reconnecting after 0.5 s instead of 2 | 38–69 | 165 / 290 / **392 ms** | 5.8 / 12.8 s | 6,977 | 29 |
| Busy | 55–83 | 136 / 293 / **736 ms** | 4.5 / 9.3 s | 1,452 | 6 |
| Busy, 4,000 of the viewers on a second machine | 33–76 | 0.24 / 0.85 / **1.2 s** | 9.2 / 28 s | 0 | 0 |
| Busy | 44–81 | 0.16 / 2.5 / **3.4 s** | 32 / 47 s | 0 | 0 |
| Before history reads were shared, after 0.5 s | 120–137 | 3.5 / 9.5 / **10.2 s** | 13.7 / 20.6 s | 64,255 | 362 |

In the first minute of each of these runs all 50,000 connections accounted for all
3,000 messages, received the same stream, and none was lost. The 500 ms target for
the 99th percentile was met in two of the five runs with the present code. The one
on a quiet machine is the best guide to a server that does only this. In the run
with a second machine the viewers on both were equally late (1.2 s), so the delay
was in the busy machine that ran the gateways. In the run where viewers took 32
seconds to come back, 9,320 connection attempts failed first.

The slow delivery in the last row is the machine's load, not the old code, which
delivered live messages the same way. Its failed calls are the old code: an
earlier run at a load average of 30–79 had 64,875.

A sixth run had 8,000 of the viewers on the second machine, which has 4 cores and
a 1 Gbit/s link through a VPN. It lost 5,445 connections in the first minute.
Tried alone, 4,000 viewers there passed (99th percentile 468 ms, 245 Mbit/s) and
8,000 did not (1.9 s, 490 Mbit/s, its processor 60–70% busy). So that machine or
the way to it holds somewhere between the two; which is the limit was not found.
Try each client machine alone before a larger run.

What a gateway costs, for each 10,000 connections to a channel this busy. #84
uses these:

| | Idle | 50 messages a second in, 30 delivered |
|---|---|---|
| Memory, above the 70–75 MB of an empty gateway | 330–360 MB | 335–365 MB |
| Hardware threads | 0.03–0.04 | 1.0–1.2 |
| Sent to viewers | almost nothing | 67 MB a second, 0.54 Gbit/s |

- After another gateway's viewers arrived, memory was 380–530 MB for each 10,000.
- The processor time comes in a burst every 150 ms, so a gateway needs more
  threads than the average for delivery to stay fast. Over loopback it also
  includes the receivers' share of TCP, so a gateway with viewers elsewhere should
  use less. TLS is not included: the web front does that.
- The bytes are those of the WebSocket, uncompressed. TCP and TLS add to them.
- Bandwidth runs out first. A 1 Gbit/s link carries about 18,000 viewers of
  such a channel at most.

## Pinned versions

The latest stable releases on 2026-12-04. `scripts/install-chat.sh` downloads the
release binaries and checks their SHA-256 sums.

| Component | Version | Pinned in |
|---|---|---|
| nats-server | 2.15.3 | `scripts/install-chat.sh` |
| Centrifugo | 6.10.4 | `scripts/install-chat.sh` |
| `nats.go` (chat service) | 1.56.0 | `control/go.mod` |
| `centrifuge-go` (integration test client) | 0.13.0 | `control/go.mod` |
| `centrifuge` (web client) | 5.8.0 | `web/package.json` |

## Test

`make check` runs the integration tests in `control/chat`: pinned nats-server,
the chat service and two gateways, three in one test, with this directory's `centrifugo.json`, and
WebSocket clients on both. They check that messages cross between the gateways
within 500 ms, carry the receive time, and come back as history; each moderator
action and limit; what the console reads; holding, approving and rejecting
messages, and a classifier that holds, fails or does not answer; and batching
and sampling in a busy channel. `TestThreeGateways` adds a third gateway while 40
viewers stay connected to the first two, checks that all 70 then receive the same
batches and one deletion, each published once, and kills the third to see its
viewers come back. They use free ports, or five from `CHAT_TEST_PORT` up.
`TestRemoteGateway` and `TestStolenGateway` check a gateway on another server: the same chat as
at home, and what a stolen one is refused.
`TestFrontSpreadsChat` and `TestFrontStaysUpWhenChatIsFull` need Caddy, which CI does not have
([deploy/tv](../tv/README.md#more-chat-gateways)). `make e2e` signs up accounts and repeats the two-browser case, a guest and a
deletion on the chat page, with the chat stack on ports 4499–4501
(`E2E_CHAT_PORT`). Its console test takes each action from the console, checks
that viewers cannot open it or call its methods, and reads the audit log as an
admin. A second console test turns the link rule on, checks that only the
sender sees a held message, also after a reload, and approves and rejects one
([moderate.spec.ts](../../web/e2e/moderate.spec.ts)).

## Before this leaves a development machine

- The chat service believes the user and role in each request. Only the gateways
  may be able to reach its port.
- NATS has no authentication here. Anyone who can reach it can publish messages
  the chat service never saw, and lift bans.
- Give controld and the gateways their own random `CHAT_TOKEN_SECRET` of at
  least 32 bytes (`CENTRIFUGO_CLIENT_TOKEN_HMAC_SECRET_KEY` on a gateway), and
  set the gateway's allowed origins and endpoints for the real hosts.
- A role change reaches the console and its calls within 5 minutes, when the
  chat token is renewed ([Identity](#identity)).

### Built-in command delivery

The chatd startup used by both dev.sh and switch-tv-chat.service provisions
`CHAT_INTAKE` with the other JetStream streams. It retains up to 256 MiB for
24 hours. No separate NATS CLI setup is needed.

A feature registers a matcher through `chat.Config.Builtin` and a corresponding
`intake.Handlers` entry in controld. A built-in takes precedence
over a custom command with the same invocation. For example, `!points`
uses the viewer’s channel balance. Controld sends the answer on the internal
NATS subject `intake-reply` to one chatd, which posts through SendAutomation.
The original command ID deduplicates retries in the chat stream's duplicate
window. Moderation refusals are final.

An admitted human message, including a moderator-approved hold, publishes to
`intake.<kind>.<channel>` before live sampling. The channel is the lowercase
account name. Retrying with the same chat ID uses JetStream's ten-minute
duplicate window.

The durable consumer `controld` acknowledges after the handler commits. A
handler must write through the supplied transaction so a redelivery after a
crash finds its receipt and skips the change. The hourly sweep removes receipts
older than two days. Failed handlers retry after five seconds.

### Channel moderators

In the producer desk's **Roles** section, choose **Add role**, enter an account
name and pick Moderator. The owner removes the grant in the same table. Open the moderation console for that broadcast at
`/moderate?broadcast=alice.hang` (for Alice). Grants apply only to that
room. Platform moderators and admins still moderate every room. Reload chat to
refresh the controls after a grant changes.

The channel's owner needs no grant in their own room: `auth.CanModerate` counts
the streamer or admin whose account name is the channel as one of its
moderators. They can delete, warn, time out, ban and unban, change the slow,
link, followers-only and emote-only modes, clear chat, turn on raid mode, review
held messages and appeals, and read a chatter's record in that room, and the
audit log names them as the actor. Their role gives them nothing in another
streamer's room. The whole audit log (`chat:audit`) stays admin only; the owner
reads [their channel's part of it](#channel-activity). Moderation in every room
stays with platform moderators and admins.

`chat:moderators` accepts a channel, an action (`list`, `grant` or `remove`)
and a name for changes. Only the owner can use it. Chatd asks controld on its
internal listener for current grants on each room call. A failed lookup grants
no extra access. Include the channel in `chat:user` for room-scoped access.
The existing audit log records grants, removals and moderation actions.
The auth migration adds `channel_moderators` with cascading user references.
Go callers pass the viewer and channel owner's UUIDs to `auth.CanModerate`.

### VIPs

A streamer names trusted viewers as VIPs in the desk's **Roles** section. A VIP's messages carry the `vip` badge, and in that channel they
skip slow mode, link holding, followers-only chat and the
[confirmed email](#confirmed-email) rule. Everything else applies to them as to any viewer: blocked words, screening rules, the classifier,
emote-only chat, raid mode, the rate limit and the [chat delay](#chat-delay).
A VIP has no moderation rights.

The same `chat:moderators` call manages the list, with the actions `vips`, `vip`
and `unvip` in place of `list`, `grant` and `remove`; only the owner can use it,
and the audit log records `vip` and `unvip`. Chatd learns a sender's role from
the same controld lookup as moderator grants, so a removal counts on the next
message. The auth migration adds `channel_vips`, which `auth.CanModerate` does
not read.

### Scheduled announcements

In Chat settings → Channel tools, owners can choose a one-off or weekly
announcement. Enter the first local date and time and an IANA zone such as
`America/Chicago`. Use the same name to replace a timer or Remove to cancel.
Weekly posts keep the local time across daylight saving changes. A missing
spring-forward time skips that week. An ambiguous fall-back time fires once.

Chatd checks saved timers every 15 seconds even in quiet rooms. The oldest due
announcement shares the room's one-post-per-minute limit with interval timers.
After downtime a weekly timer catches up once. Chatd reserves the occurrence
in JetStream before sending through the usual Zaal bot checks. A crash or
rejected send after reservation can lose that post. It is never retried.

### Private warnings

Use `/warn name reason` in chat. A viewer can have one pending warning per
channel. Only that viewer can retrieve the reason with `chat:warning`. Chatd
refuses messages until `chat:ack` names the pending warning ID. The warning
survives reconnects. The audit log records both actions with the same ID and
omits the private text.

Clients do not poll. The history reply carries a pending warning in
`room.warning` (`{"id", "reason"}`), so one made while the viewer was away shows
when they join. While they are connected, chatd publishes
`{"type": "warning", "channel": "chat:<stream>"}` to their account's own channel,
`personal:#<user id>` (NATS subject `personal.#<user id>`), whenever the warning
is made or acknowledged, and each of their pages then asks `chat:warning`. The
push holds neither the warning nor its reason.

The gateway subscribes every signed-in connection to its own account's channel
(`client.subscribe_to_user_personal_channel` in
[centrifugo.json](centrifugo.json)). No client may subscribe to one, so nobody
else can tell who was warned; guests get none. A push lost while a gateway is
cut off from NATS is made up when the viewer joins again, or tries to send and
is refused (431).

A page from before this change still asks `chat:warning` every five seconds,
which keeps working. The other way round, a new page needs the new chatd and
gateway configuration to show a warning before a send is refused, so deploy them
with the web app or before it (`deploy/tv/install.sh` does).

### Private records on user cards

Open a chatter's card and expand **Channel history and private notes**.
`chat:record` reads the latest 50 actions for this account in the room,
including warnings, time-outs, bans, deletions and new chat reports. Reports
show the reason without the reporter or message evidence. Controld and chatd
must use the same NATS server. If the audit write fails, the original report
remains available on the platform console. Older reports are not backfilled.

`chat:note` accepts a user ID and a one-line note of up to 500 characters in
`reason`. Only the channel team can read it. Notes stay in the audit log for
its normal retention period. They never appear in public chat or in the
subject's own record, even when that account has admin access.

### Test rules on the producer desk

Choose **Log only** (`log`) on any screening rule or spam limit, save, then
open the producer desk and select **Refresh matches**. Each matching test
rule logs independently. The first enforcing limit or rule still applies,
as do the moderator link setting and classifier. Saving a new action affects
the next message.

Only the owner can call `chat:catches` with the channel. The desk groups
matches by rule. CHAT_CATCHES keeps up to ten references per rule and room
for 24 hours, up to 64 MiB overall. Text comes from visible chat history.
Held, removed and expired messages show only the sender and time. The audit
log records the rule and message ID under its usual retention policy.

### Spam limits

Under Spam limits on the Message filtering card, set the maximum messages per viewer over ten seconds,
identical messages over ten seconds, or mentions in one message. Each accepts
1–100 and an action. Off disables that limit. The first exceeded enforcing limit wins
in the order shown. Hold sends the message for review, delete blocks it,
time-out stops the sender for ten minutes and log only continues normal
screening. Each action is audited. Moderators and the channel owner are exempt.
Each chatd counts its own traffic. Restarting it clears the ten-second windows.

### Raid mode

This protects chat from floods. It does not send viewers to another channel.
On the Channel protection card, choose a threshold (0 disables automatic activation) and
a duration in seconds (default 600). When detection is enabled, controld
counts distinct first attempts in the room over the last minute. Accounts
less than 24 hours old also count on repeat attempts, once per account in
the window. Counting starts when the feature is enabled. The additive
`chat_arrivals` table keeps one timestamp per channel and account and deletes
the row with either account.

Above the threshold, or on `/raidmode`, only followers with accounts at least
24 hours old can chat, at most once per ten seconds. Moderators are exempt.
Stricter rules still apply. The owner and moderation desks show the deadline.
Use `/raidmode off` to end it early. Chatd keeps the deadline in JetStream
and resumes the timer on restart. The temporary restrictions expire together
without overwriting the normal settings. Both transitions enter the audit log.

### Ban appeals

A banned viewer opens the channel page and submits a one-line appeal of up
to 500 characters. Reload that page to see the reply, even after an unban.
Only one appeal may be open per ban. After a decision to keep the ban, the
viewer can submit again 30 days after the previous submission. A new ban
starts its own clock.

A new appeal also appears under **My channel** in the streamer's bell
([control/README.md](../../control/README.md#channel-events-for-the-desk-and-browser-sources)).

Open **Ban appeals** on the moderation page for the channel. The streamer,
appointed moderators and platform moderators can read the ban entry and
room history. A reviewer must reply and choose keep, unban or shorten.
Shortening converts a permanent ban into a time-out of one second to 14 days
from the decision. A separate unban or replacement ban closes pending appeals
as superseded.

The gateway exposes `chat:appeal` for the caller's status and submissions
(`action=submit`, `text`). Use `chat:appeals` for the inbox and decisions
(`appeal_id`, `user_id`, `action`, `text` and `seconds` for shorten).
Chatd provisions CHAT_BAN_LOCKS for minute-long write leases and CHAT_APPEALS
for the cases. Closed cases and their replies expire after 180 days. The
audit log records the decision and ban revision without the private text.

### Watch log

Open **Watch log** on the moderation page for the channel. The streamer,
channel moderators and platform moderators can add or remove accounts by
name, change conditions and refresh the latest 100 matches. The API checks
current grants on each read or change.

All five conditions start enabled. A message can match several conditions.

- A moderator marked the sender as watching in this room.
- The account was less than 24 hours old at send time.
- This was the first message observed from this account in the room since
  the watch log started. A pair of account IDs records prior participation,
  even when the condition is off.
- Screening or link holding sent the message to review.
- The account or one of its messages had an open chat report in this room.

Changing conditions affects future messages. Approval does not record a held
message twice. Approvals, rejections and deletions follow the exact message.
Warnings, bans, time-outs, unbans and appeal decisions follow the sender's
latest matching message in the room. The log excludes notes and reply text.

Controld migrates the safety tables after reports. Chatd posts messages and
actions to the internal listener at `/internal/safety`. A failed write is
logged and can leave a gap. It does not undo a send or a moderator action.
The public endpoint `/api/channels/{channel}/watch` accepts GET and JSON PUT
with a `conditions` array, a `watch` name or a `remove` name. Unflagged
messages disappear from reads after 30 days. The hourly cleanup deletes
them and their associated actions. A non-null `flag_id` retains evidence.

#### Flags and private links

Select one or more messages from the same chatter. Choose harassment, hate,
spam, ban evasion, doxxing or other, add up to 4,000 characters of private
context and choose **Flag with evidence**. Open **Context and evidence** to
review the messages later. A flag lasts 90 days. Anyone who can moderate
this channel can renew an active flag for 90 days from now or withdraw it.
Ending a flag removes it from active lists and shared categories immediately.
Hourly cleanup deletes the flag and its evidence 30 days after it ends.
A message supporting another flag stays until that retention period ends too.

To share, choose **Selected messages only** or **Chatter record**, give the
link a private label and set a lifetime of 1 to 30 days. Copy the link before
leaving the page. Share it privately with the intended reader. Anyone who
receives it can read the channel and chatter names, message times and text.
A record includes that chatter's latest 100 logged messages in this channel
and active flag categories at creation. Later messages and flags stay out.
Context, labels, moderator identities, actions and watch conditions stay
private. Links never extend retention and stop working when the last shared
message expires. Deleting the chatter or channel
account removes the flags, logged messages and links.

Use **Revoke link** to stop future reads immediately. Revocation cannot recall
a copy someone already made. To read again after a reload, reopen the original
link and choose **View evidence**. Zaal keeps only a SHA-256 hash of the
random 256-bit token. The private page removes the fragment from browser
history and sends the token only in the JSON body of POST
`/api/safety/read` on request. Keep request and response bodies out of logs.
Chat rejects watch links and skips their previews.

JSON POST to the watch endpoint takes an `action`. For `flag`, send logged
`messages` IDs, `category` and `context`. For `messages` or `record`, send
`messages`, `label` and `days`. A record uses one message ID to identify the
chatter. Only link creation returns a token. Send `id` for `renew`, `withdraw`
or `revoke`. GET lists active flags and links alongside the watch log.
