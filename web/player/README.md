# switch-tv player

The player our pages embed. It plays one broadcast through an engine behind our
own interface: the MoQ engine wraps `@moq/watch`, the LL-HLS engine wraps
hls.js, and the Stage engine wraps livekit-client for the [front row](#front-row).
It picks the engine itself and switches between them; see [Tiers](#tiers). The
watch page (`web/src/watch.ts`) uses it.

## Use

```ts
import { createPlayer } from "../player/index.ts";

const player = createPlayer(document.getElementById("player")!, {
  relayUrl: "http://127.0.0.1:4480",
  hlsUrl: "http://127.0.0.1:4470/test.hang/index.m3u8",
  broadcast: "test.hang",
  muted: true,
});
player.on("latency", ({ ms }) => console.log(ms));
```

The player adds a canvas (MoQ) or a video element (LL-HLS) to the container,
sized to its width, and starts playing.

| Member                              | Meaning                                                                                                                                                                                                              |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createPlayer(container, options)`  | Options: `relayUrl` or `session` (see [Relay tokens](#relay-tokens)), `broadcast`, `hlsUrl` (see [Tiers](#tiers)), `muted` (default `false`), `volume` (0 to 1, default 1), `frontRow` (see [Front row](#front-row)) |
| `play()`, `pause()`, `paused`       | Pause holds the picture and silences the sound. Play resumes at the live edge                                                                                                                                        |
| `muted`                             | Read or set. Browsers play no sound until the viewer has interacted with the page                                                                                                                                    |
| `volume`                            | Read or set, clamped to 0 to 1. Setting it does not unmute                                                                                                                                                           |
| `tier`, `rung`, `latency`           | Latest values of those events                                                                                                                                                                                        |
| `wallClock`                         | When the frame on screen was captured, as a `Date`; see [Wall clock](#wall-clock)                                                                                                                                    |
| `on(event, listener)`               | Returns a function that stops listening. A late listener gets the latest value at once                                                                                                                               |
| `joinFrontRow()`, `leaveFrontRow()` | Takes a front-row seat and watches the Stage room, or leaves it; see [Front row](#front-row)                                                                                                                         |
| `keepDrawing(keep)`                 | Keeps the picture moving while the tab is hidden or scrolled away, for a picture-in-picture window (live tier)                                                                                                       |
| `close()`                           | Stops playback, removes the canvas and gives back a front-row seat                                                                                                                                                   |

| Event       | Value                                                                                                                                                                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tier`      | `{ tier, reason }`: `"live"` (MoQ), `"fallback"` (LL-HLS) or `"stage"` (the front row), and why; once at start and at every change. See [Tiers](#tiers)                                                                                                     |
| `transport` | The active connection. See [Checking the transport](#checking-the-transport).                                                                                                                                                                               |
| `delivery`  | `{ transport, cause }`: the connection once it has settled, and what kept the view off a better one. See [Checking the transport](#checking-the-transport)                                                                                                  |
| `relay`     | `{ from, to, cause }`: the player left a relay, for `to` unless none took over. See [When a relay is lost](#when-a-relay-is-lost) and [slow](#when-a-relay-is-slow)                                                                                         |
| `frontRow`  | `{ available }`: whether the stream's Stage room is live with a seat free, while not in the front row. Only with a `frontRow` option                                                                                                                        |
| `rung`      | `{ id, width, height, bitrate }` of the video on screen; before the first picture, of the one selected. Fields the stream does not declare are `undefined`                                                                                                  |
| `latency`   | `{ ms, targetMs }`, twice a second while playing and on screen. See [Latency](#latency)                                                                                                                                                                     |
| `startup`   | `{ ms }`, once: from the start until the first picture moves, on whichever tier                                                                                                                                                                             |
| `rebuffer`  | `{ ms }`: a picture that stalled while it should have played moves again, after this long. A switch of tier ends a stall                                                                                                                                    |
| `error`     | `{ code, message, fatal }`. `unsupported`: no video rendition this browser can decode. `connection`: no session with the relay; not fatal while the engine is still retrying. A MoQ failure the player falls back from is reported as a tier change instead |

## Tiers

The player starts on MoQ (the live tier) and falls back to LL-HLS (the fallback
tier), as section 4.7 of the [architecture plan](../../docs/architecture-plan.md)
lays out. It needs the broadcast's LL-HLS playlist for that: the `hlsUrl` option,
or the `hls_url` the session endpoint returns when controld has `HLS_URL` set
([packager](../../services/packager/README.md)). Without either it stays on MoQ,
and so it does with a session that returns no `hls_url`: the player falls back
only to a playlist it already knows.

Each `tier` event gives the reason:

| Reason        | Tier       | When                                                                                                                                                   |
| ------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `start`       | `live`     | At start, in a browser with `WebTransport` and `VideoDecoder`                                                                                          |
| `unsupported` | `fallback` | At start, in a browser without them, or when MoQ reports that it can decode none of the renditions                                                     |
| `timeout`     | `fallback` | MoQ showed no picture within 1.5 s of the start                                                                                                        |
| `error`       | `fallback` | The MoQ session failed for good, such as a refused token that cannot be renewed, or its [relay was lost](#when-a-relay-is-lost) and no other took over |
| `stalls`      | `fallback` | During playback, the MoQ picture stalled three times within 30 s, or once for 2 s                                                                      |
| `full`        | `fallback` | The session said that [every relay is full](#when-every-relay-is-full)                                                                                 |
| `retry`       | `live`     | MoQ played again; see below                                                                                                                            |
| `seat`        | `stage`    | The viewer took a front-row seat and the room showed a picture                                                                                         |
| `left`        | `live`     | Back from the front row: the viewer left, the room dropped them or the seat lapsed. `fallback` in a browser without MoQ                                |

A stall is a picture that has not changed for 500 ms while it should be playing:
not paused and on screen.

At start, and after a fatal error, there is no picture worth keeping, so the
player replaces MoQ with LL-HLS at once. After stalls it switches without a gap:
it starts LL-HLS silently in an invisible layer over the MoQ canvas, keeps MoQ on
screen, and swaps the two when the video first plays. hls.js can only start
decoding at a keyframe, at the start of a segment or an independent part, so the
first picture it shows, and the switch, lands on one. If LL-HLS does not play
within 10 s the player stays on MoQ and tries again after the next stall. The
picture jumps back by the difference in latency, about 1 to 2 s.

On LL-HLS for any reason but `unsupported`, the player tries MoQ again the same
way after 10 s, then 20, 40 and so on up to every 5 minutes. A try that shows no
picture within 10 s is dropped. `@moq/watch` subscribes at the start of the
newest group, which is a keyframe. LL-HLS stays on screen until then, so the
picture skips ahead but does not stop: around the change it stood still for
150 ms at most, in 30 runs on GitHub's runners on 2026-12-23 at 360p, 720p and
1080p, with the sound on and off.

`make e2e` checks this in
[web/e2e/fallback.spec.ts](../e2e/fallback.spec.ts) through a proxy in front of
the relay that can drop all traffic: the player starts on LL-HLS without
`WebTransport` and without `VideoDecoder`, and when the relay is cut off before
the start. With the relay cut off mid-stream it switches to LL-HLS (3.9 s after
the cut on the production server on 2026-12-05, in one run), and back to MoQ at the first retry
once the relay returns, with the picture moving through that change.

### When a relay is lost

With several relays ([control](../../control/README.md#several-relays)) the
session names the one it grants. Only then does the player look for another when
its relay is lost; with one relay everything above stands.

A stalled picture does not say whether the relay died or the link is slow, and a
dead relay is silent: the browser closes the session only after about 10 s without a
packet. So when a stall begins, or when the session closes, the engine opens a
second connection to the same relay with the same token:

| The relay                                            | The player                                                                                                                              |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| answers within 1.5 s                                 | Goes on. LL-HLS follows after 2 s, as with one relay. At the second stall the player tries [another relay](#when-a-relay-is-slow) first |
| does not answer, or refuses                          | It is lost. The player asks for another                                                                                                 |
| could not be reached for the first connection either | The same, at once; the 1.5 s limit of the start still runs                                                                              |

To replace a lost relay the player calls `session` with `failed`, the relays it
lost in the last three minutes, after a random wait of up to 3 s. All of a dead
relay's viewers find out together, and this keeps 10,000 of them to about 3,300
requests a second. The next relay takes over in the same engine, so the tier, the
pinned rung, the volume and a floating picture stay. A copy of the last frame
covers the canvas meanwhile, which the engine paints black when a session ends.

It goes to LL-HLS, behind that last frame, when the session names a relay that
failed (there is no other), when the next relay cannot be reached either, or when
it shows no picture within 3 s of the session's answer. That can take a second, in which
controld makes sure that the next relay [answers](../../control/README.md#several-relays). The retries on MoQ also name the failed relays.
If the picture comes back on the lost relay first, the player stays there.

The `relay` event gives the IDs and the cause: `closed` when the session had
ended, `unreachable` when the relay fell silent or never answered, and `moved`
when a renewal was granted another relay, as when controld finds one unhealthy.
A renewal otherwise asks to stay, with `relay`. `slow` is [below](#when-a-relay-is-slow).

A relay that stops cleanly keeps its sessions for up to 10 s and asks them to
reconnect, which the MoQ client does, to the same address. The player looks for
another relay only when the session ends.

`make e2e` kills an edge relay under a player in
[web/e2e/failover.spec.ts](../e2e/failover.spec.ts), with a second relay linked
to it carrying the same broadcast. In twelve runs on the production server on
2026-12-23 (load average 16 to 39) the picture held still for 1.4 to 4.0 s, 2.9 s
in the median, up to 3 s of which is the random wait. It went on over
WebTransport each time, with no request for LL-HLS. The test also checks that a player
with no other relay goes to LL-HLS, and that one whose encoder hangs asks for no
other relay.

### When a relay is slow

A relay with more to do than it can still answers, and its viewers' pictures stutter. A slow
link looks the same from here, and there another relay does not help. So the player tries
another relay once:

1. At the second stall within 30 s it waits a random part of a second and calls `session` with
   the relay it is on and `slow`. The old relay plays on meanwhile, and LL-HLS does not start.
2. It connects to the relay it is given. Once that one has the broadcast, within 1.5 s, it takes
   over in the same engine as at a renewal. The `relay` event says `slow`.
3. For a minute it plays with the [delay](#latency) from before the first stall. The stutter has
   raised the engine's own, often to about 900 ms, and without this the picture stood still for
   0.6 to 1.2 s on the new relay until that much was in hand.
4. The stalls before the move still count. If the picture stalls once more within 30 s of the
   first, the link is what is slow, and LL-HLS takes over.

When the session names the same relay again, or the new one does not take over, the stalls decide
as with one relay: LL-HLS at the third, or once one has lasted 2 s. The session refuses when no other
relay has room and when [too many](../../control/README.md#several-relays) leave the same relay at
once. After an attempt the player makes no other for 5 minutes, so a viewer on a slow link does
not move back and forth.

`make e2e` checks this in [web/e2e/failover.spec.ts](../e2e/failover.spec.ts) with an edge relay
that is stopped again and again. The [chaos suite](../../tools/chaos/README.md) does it with
a relay that gets too little processor time.

### When every relay is full

With [capacities set](../../control/README.md#a-full-relay), the session can answer that no
relay has room: `moqRetryMs` in the grant. The player then starts on LL-HLS at once and opens no
connection to the relay. After that time, instead of the 10 s of other reasons, it starts MoQ
behind the picture as for any retry. That asks the session first, so while the relays are still
full it ends there, and the player waits as long as the new answer says. The same answer to a
player that lost its relay brings LL-HLS behind the last frame. Without an LL-HLS playlist the
player takes the relay it is offered.

`make e2e` checks this in [web/e2e/fallback.spec.ts](../e2e/fallback.spec.ts), with the session
played by the test.

### Checking the transport

On the watch page, open **Settings → Stats for nerds**. For the network
checks in #14, record the UTC time, network, transport and delay after the
first picture and again after any tier change. `controld qoe-report` counts
viewers by transport and cause ([control](../../control/README.md#qoe-report)).

`player.transport` and the `transport` event report `webtransport` or
`websocket` from the active MoQ connection, including after renewal or
reconnection. They report `ll-hls` during fallback and `unknown` while a
connection opens or a Stage room is active. A retry stays hidden until its
first picture replaces the previous engine.

Browsers without WebTransport or VideoDecoder start on LL-HLS when a fallback
playlist is available. In supported browsers the bundled MoQ client gives
WebTransport a head start and then tries WebSocket too. Its WebKit path
tries WebSocket alone.

The `delivery` event reports each settled transport once, with a cause unless it
is `webtransport`:

| Cause             | What kept the view off a better transport                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `no-webtransport` | The browser has no WebTransport the MoQ client uses. It uses none in WebKit or in Firefox before 153                                                                     |
| `no-decoder`      | The browser has no `VideoDecoder`, or can decode none of the renditions                                                                                                  |
| `permission`      | The browser denies this site the local network. Chrome asks only when the relay has a local address                                                                      |
| `refused`         | The browser reported that the WebTransport connection failed: the network rejects UDP, or what answered does not speak WebTransport                                      |
| `timeout`         | WebTransport was still connecting when WebSocket connected or the player gave up, as when the network drops UDP. Or MoQ was connected and showed no picture within 1.5 s |
| `stalls`, `error` | The tier reasons of the same names                                                                                                                                       |
| `full`            | Every relay was full, so MoQ was not tried                                                                                                                               |

On `ll-hls` after a start with no MoQ session at all, `refused` and `permission`
stand for WebTransport, and WebSocket had not connected either. The MoQ client
does not say how WebTransport lost the race, so [dial.ts](dial.ts) wraps the
page's `WebTransport` constructor and watches the client's own dials; it makes
none. A view that starts on LL-HLS after 1.5 s and gets MoQ over WebSocket at
the retry reports both, in that order.

`make e2e` checks four networks in
[web/e2e/fallback.spec.ts](../e2e/fallback.spec.ts): UDP open, dropped without a
word, rejected with ICMP, and a browser without WebTransport.

Median time to the first picture in ms, over five views of one Chromium (range
in brackets), on 2026-12-23. The browser, relay and packager shared a network
namespace with an nftables rule on the viewer's UDP and `tc netem` for the
round trip; load average 15–31.

| Added round trip | WebTransport (UDP open)    | WebSocket (UDP dropped)    | WebSocket (UDP rejected)                              | LL-HLS (no WebTransport) |
| ---------------- | -------------------------- | -------------------------- | ----------------------------------------------------- | ------------------------ |
| 0 ms             | 104 (103–108)              | 705 (607–925)              | 605 (604–705)                                         | 279 (213–335)            |
| 50 ms            | 603 (603–604)              | 1005 (1004–1018)           | 1008 (1005–1108)                                      | 1255 (1195–1400)         |
| 100 ms           | 1105 (1104–1305)           | 1404 (1304–1407)           | 1405 (1305–1407)                                      | 2470 (2382–3007)         |
| 150 ms           | 5202 on LL-HLS (5171–5565) | 5267 on LL-HLS (4703–5774) | 5258 on LL-HLS (4987–5312), none within 6 s in 2 of 5 | 4075 (3239–4140)         |

At 150 ms no view had a MoQ picture within 1.5 s, though the MoQ session was up
after about 0.9 s with UDP open and 1.2 s without, so all of them started on
LL-HLS. The local relay's `http://` address costs WebTransport two round trips
for its certificate that a production relay's does not.

### LL-HLS engine

[hls.ts](hls.ts) loads hls.js only when it is needed, and plays with
`lowLatencyMode`. Safari plays the playlist itself, without rung, latency or wall
clock readings; this is untested.

- `rung` is the hls.js level playing, with the size and bitrate the playlist
  declares.
- `latency.ms` is how far playback trails the newest media the playlist lists
  (`hls.latency`), held at 2.5 s ([Latency](#latency)). Before the hold, on
  loopback, it was 1.3–2.4 s; see the
  [packager](../../services/packager/README.md#latency).
- `wallClock` is the playlist's `EXT-X-PROGRAM-DATE-TIME` for the picture on
  screen, which the packager sets to the capture time, so clips and the latency
  reading work on this tier too.
- Pause stops the video; play jumps to the live edge.
- A signed playlist is renewed while it plays; see
  [Signed LL-HLS URLs](#signed-ll-hls-urls).
- A browser that refuses to play with sound before the viewer has interacted with
  the page gets the video muted, and sound comes on with the next `muted = false`
  after a click.

#### When the packager restarts

A restart of the [packager](../../services/packager/README.md#when-a-transcoder-fails) or
of MediaMTX takes every playlist away for some seconds, and then numbers other segments
like the old ones. hls.js gives up on either. The engine then

1. plays what it has buffered, about 2.5 s;
2. asks for the playlist about once a second (0.75–1.25 s, so that viewers do not come all
   at once), and after ten tries every 10 s;
3. loads the stream again in the same video element once the playlist answers, behind a
   copy of the last picture. A rendition the viewer chose is chosen again.

A stream that ended looks the same, so it asks then as well, until the page closes the
player. The viewer sees one rebuffer. The `error` events are not fatal, unless the engine
never had a picture.

A new playlist has little media, and hls.js may set the position before all of it. It then
loads nothing for about 5 s. So until there is a picture, the engine moves to the first
media buffered.

Measured on 2026-12-23 in Chromium, with the packager stopped for 1 s under a player of a
stream with its full ladder, on a machine shared with other work: the picture moved again
4.2–5.3 s after the stop, with a rebuffer of 1.9–2.9 s, in six runs. Most of that is the
packager's own start: its playlist was back after about 4 s.
[web/e2e/fallback.spec.ts](../e2e/fallback.spec.ts) restarts the packager under one player
and kills MediaMTX under another, and allows 10 s.

## Relay tokens

The managed relay serves only viewers with a token (#26). Instead of `relayUrl`,
pass `session`: a function that returns `{ url, ttlMs }`, the relay URL with the
token as its `jwt` parameter and how long the token lasts, and the relay's ID as
`relay` when there are several. The watch page uses
`relaySession` from `web/src/session.ts`, which asks the control plane's
`GET /api/session`.

The relay closes a session when its token expires, and `@moq/watch` 0.22 cannot
hand a live session a new token. So after three quarters of the lifetime the
engine fetches a new token, opens a second connection with it, waits until that
connection sees the broadcast (at most 5 s), and only then moves the player to
it and closes the old one. The new subscription starts at the latest group.
While playing, the renderer has no frame for a moment and paints the canvas black
(see [Wall clock](#wall-clock)). In `make e2e`, with 15 s tokens, the gap lasted
at most 35–83 ms across four renewals, one to three frames at 30 fps.

A failed renewal is reported as a non-fatal `connection` error and retried after
1, 2, 4, 8 and then every 10 s. A refused token is retried the same way.

### Signed LL-HLS URLs

When the session's grant has `hlsTtlMs`, its `hlsUrl` stops working after that
long ([control](../../control/README.md#ll-hls-urls)). The token is in the path,
so [hlsurl.ts](hlsurl.ts) can exchange it between two requests: after three
quarters of the lifetime it asks the session for a new URL, and from then on
sends hls.js's requests to the new one, whichever address the playlist was first
loaded from, even on another host. Playback does not restart. If the session
does not answer it keeps the old URL and tries again after 1, 2, 4, 8 and then
every 10 s. After a laptop slept past the end, requests wait for the new URL. In
`make e2e`, with 12 s tokens, 30 s of playback used four without a stall.

A browser's own HLS player cannot be redirected like this. It is loaded again at
the same moment, a short stall about every 45 minutes; only iPhones too old for
Media Source play that way. Without `hlsTtlMs` nothing changes.

### When a CDN is lost

With several CDNs ([control](../../control/README.md#several-cdns)) the session
names the one in `hlsUrl`, as `cdn`. Only then does the player look for another when
its CDN stops serving it; without the name nothing changes. A CDN is lost when

- requests fail for half a second or more with no answer in between. hls.js tries
  again after a second, so that is the second failure;
- three requests fail within 10 s, whatever the others do; or
- a request has had nothing for 3 s, and no other got anything meanwhile.

A failure is no answer, a server error or a refused token (403). A file that is not
there (404) is not one: the stream has ended, or the part is not out yet.

The player then calls `session` with `failedCdns`, the CDNs it lost in the last three
minutes, after a random wait of up to 2 s, which keeps 10,000 viewers of a dead CDN
to about 5,000 requests a second. It sends hls.js's requests to the new address and
has it load on from where the picture is, in the same video element. The buffer
holds about 2 s, so the picture stands still for what the rest takes, and playback
then catches up by [playing faster](#latency). If the next one fails as well, or
there is no other, the player asks again after 1, 2, 4, 8 and then every 10 s, and
plays on when one answers.

`make e2e` takes the first of two edges away under a player in
[web/e2e/fallback.spec.ts](../e2e/fallback.spec.ts), on 2026-12-23 on a machine shared
with other work:

| The first edge  | On the other after | The picture stood still for | Runs |
| --------------- | ------------------ | --------------------------- | ---- |
| is killed       | 1.2–2.6 s          | 0–0.2 s                     | 9    |
| stops answering | 4.3–5.9 s          | 1.7–3.2 s                   | 10   |

Not covered: a browser's own HLS player, which changes CDN only when its URL is
renewed, and a CDN whose playlists load while its parts hang, which hls.js gives up
on after 10 s each.

## Latency

LL-HLS holds a target latency by playing up to 5% faster or slower, never by
jumping ([latency.ts](latency.ts)). `targetMs` is that target: 2.5 s, as section
4.7 of the [architecture plan](../../docs/architecture-plan.md) asks. On MoQ,
`targetMs` is the engine's own delay; nothing holds 300 ms there (#143). The rate is in
proportion to the distance from the target, rounded to 1% steps, at the full 5%
from 200 ms off on MoQ and 500 ms off on LL-HLS. Readings within 25 ms (MoQ) or
100 ms (LL-HLS) of the target leave the rate alone.

- **LL-HLS** sets `video.playbackRate` between 0.95 and 1.05 twice a second. It
  speeds up only with at least 1 s buffered ahead, so catching up does not run
  the buffer dry. hls.js starts and resumes playback at the target
  (`liveSyncDuration`), and its own rate control, which only speeds up, is off. It
  does not raise the target after a stall (`liveSyncOnStallIncrease: 0`).
- **MoQ**: `@moq/watch` 0.22 presents each frame a set delay after the earliest
  arrival it has seen for that timestamp, and the engine leaves that delay on
  `"auto"`, sized from how late frames arrive: about 100 ms on loopback. Audio
  that falls behind the clock plays up to a few percent faster until it catches
  up (the engine's time stretch, at most 200 ms behind before it skips), so a
  burst from the publisher no longer drops audio. Until 2026-12-06 the player
  used `@moq/watch` 0.6.6, which skipped every audio group older than the delay:
  RTMP audio arrives in groups of about 107 ms against an 83 ms delay, so the
  sound popped and stuttered and the picture lost frames when unmuted (#143,
  #144, #150). The player worked around three 0.6.6 faults that 0.22 fixes
  itself: only the first audio chunk of a group was a key chunk, each skipped
  group reset the clock, and a new publisher kept the old clock reference
  (#136). With the sound on, the picture draws 30 frames a second and the tone
  in `make e2e` plays over 90% of the time
  ([web/e2e/audio.spec.ts](../e2e/audio.spec.ts)).

After a stall, MoQ comes back on its own: frames that arrive late are shown as
soon as they decode, so the picture skips back to the target. The target itself
moves, though: `@moq/watch` 0.22 sizes the `"auto"` delay from the 95th percentile
of how late frames arrived, forgetting old readings with a half-life of about
20 s (`@moq/hang`'s `container/jitter.js`). A 2 s stall fills that estimate with
late frames, so the delay rises to about 800 ms on loopback, holds there and
shrinks back over about a minute. A move off a [slow relay](#when-a-relay-is-slow) skips that. LL-HLS plays the stalled time back, and
catches up at 5% faster: 20 s per second behind.

`make e2e` checks both in [web/e2e/fallback.spec.ts](../e2e/fallback.spec.ts)
(the production server, 2026-12-05, one run each):

| Tier   | Injected stall                                                         | Result                                                                                                                                                                   |
| ------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| MoQ    | The relay cut off for 2 s                                              | Latency peaked at 2.0 s, then held steady at about 800 ms (the production server, 2026-12-07, `@moq/watch` 0.22); the test asks for three readings under 1 s within 40 s |
| LL-HLS | Every LL-HLS request held until the video had waited 2 s; 2.5 s in all | 4.9 s behind afterwards, within 200 ms of 2.5 s 53 s later. The rate stayed between 1.00 and 1.05                                                                        |

### What the reading measures

On MoQ, `ms` is how far the picture on screen trails the live edge: its age
against the earliest arrival the engine has seen for a frame with that
timestamp. It includes the player's delay. It leaves out capture, encoding, the upload and
the network's one-way delay, so it is not glass-to-glass time; `wallClock` gives
that.

On loopback on 2026-12-04, with the `"auto"` delay the engine uses again since #143,
against the burned-in clock of `spikes/s1-impairment/publish-barcode.sh`, median
readings of 90–121 ms went with median glass-to-glass times of 109–141 ms (six
15 s runs, muted and audible). The 300 ms hold used in between added about 200 ms
to both.

### Program switches

The relay serves the newest publisher of a broadcast name, so the Stage mix
([services/mixer](../../services/mixer/README.md)) takes a stream's broadcast over
and gives it back. Each publisher counts its timestamps from its own zero, which its
catalog clock places. `@moq/watch` 0.6.6 kept the earliest arrival it had seen
per timestamp across publishers, so on a later timeline the picture played
without the delay and the latency reading was off by the time between the two
publishers' zeros (#136); the player reset the clock itself when the catalog's
clock changed. Since 0.22 the engine starts its clock again when a new instance
of the broadcast replaces the old one. A token renewal's new connection carries
the same broadcast and resets nothing.

## QoE

`reportQoE(player, { url, broadcast })` sends the player's events to the
control plane's collector (`POST /api/qoe`, [control](../../control/README.md#player-qoe))
until the function it returns is called. The watch page calls it right after
`createPlayer`, so it sees the start. Each request is a batch:

```json
{
  "session": "32 hex digits, new for each player",
  "broadcast": "alice.hang",
  "events": [
    { "t": 1733270400000, "type": "tier", "tier": "live", "reason": "start" },
    {
      "t": 1733270400100,
      "type": "rung",
      "tier": "live",
      "rung": "720p",
      "width": 1280,
      "height": 720,
      "bitrate": 3000000
    },
    {
      "t": 1733270400600,
      "type": "transport",
      "tier": "live",
      "transport": "websocket",
      "cause": "refused",
      "relay": "eu-1"
    },
    {
      "t": 1733270400800,
      "type": "startup",
      "tier": "live",
      "transport": "websocket",
      "ms": 800
    },
    { "t": 1733270405000, "type": "latency", "tier": "live", "ms": 304, "target_ms": 300 },
    { "t": 1733270409000, "type": "rebuffer", "tier": "live", "ms": 1500 },
    {
      "t": 1733270409000,
      "type": "relay",
      "tier": "live",
      "transport": "websocket",
      "from": "eu-1",
      "to": "us-1",
      "cause": "unreachable"
    },
    {
      "t": 1733270409000,
      "type": "error",
      "tier": "live",
      "code": "connection",
      "message": "no session with the relay",
      "fatal": false
    }
  ]
}
```

- `t` is Unix milliseconds by the viewer's clock, and `tier` the tier at the time.
- `transport` events are the `delivery` events. From the first one on, every event
  carries the `transport` at the time, except in the front row.
- `relay` on a `transport` event is the relay's ID, with several relays. `relay`
  events are the player's own `relay` events; `to` is missing when none took over.
- `latency` is the latest reading every 5 s while playing, not every reading.
- A rebuffer counts from when the player notices the stall: on MoQ, after the
  picture has held for 500 ms, so a 2 s stall reports about 1.5 s. One that
  begins right after a change of tier counts too.
- Batches go every 10 s, or at once when 50 events have gathered. When the page
  is hidden or closed, what is left goes as a beacon. A batch that fails is
  dropped, and at most 200 events wait.
- Error messages are cut to 200 characters.

## Wall clock

`wallClock` is the capture time of the frame on screen, read when called. Clips
and the latency reading use it; chat does not (live chat shows messages as they
arrive, and a chat replay reads the recording's own clock). It is the catalog's wall time
of PTS zero plus the frame's presentation time, read from `sync.clock`, where the
pinned moq-dev build writes it, or from the root `clock` of older publishers
([clock.ts](clock.ts)). It is undefined before the first picture and for a
broadcast whose catalog has no clock.

A token renewal's new connection loads the catalog again, and while playing the
renderer has no frame for a moment and paints the canvas black. For up to 5 s
after a renewal, `wallClock` keeps the last frame's time through such a gap
instead of going undefined, so a clip made then still gets a time.
While paused, `wallClock` stays at the frame shown when the viewer paused: the
engine drops its subscription, and a renewal during the pause paints a newer
frame, which is not the one the viewer paused on.

The time is when ingest placed the frame, which is within a few tens of
milliseconds of capture for a live encoder; `make e2e` checks it against the
burned-in clock of an SRT stream. Measurements and the OBS exception are in
[services/ingest](../../services/ingest/README.md#capture-wall-clock-time).

## Rung switching

`@moq/watch` 0.6.6 selects the video rendition itself:

- It skips renditions the catalog marks `stalled`.
- It takes the best one that fits both the size the picture is shown at (set by
  our adapter) and 80% of the relay's estimate of the available bitrate (moq-lite
  PROBE), using the bitrate each rendition declares in the catalog.
- It subscribes to the new rendition at the start of a group, which begins with a
  keyframe, and keeps the old one on screen until the new one catches up.

That last step fails when the link is slower than the rendition on screen. The old
subscription goes on taking the whole link, the new one gets no frames, and the
switch down never happens. So the adapter adds one rule: if a switch to a lower
bitrate has not reached the screen after 2 s, it stops the video download for a
moment, which drops the old subscription. The picture holds until the new rung
arrives. It tells rungs on screen apart by their size, so the rule does not work
between two renditions of the same size.

Only video has rungs here. The engine does not drop to audio only.

### Measured under a bandwidth limit

The production server, 2026-12-04: two network namespaces as in spike S1, a 720p rung at about
3.4 Mbps and a 360p rung at 0.6 Mbps, and the relay-to-viewer link limited to
1.5 Mbps with `tc tbf` for 20–40 s.

|                                | Result                                                                                                                                                                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@moq/watch` alone (four runs) | Selected 360p, but 360p never reached the screen while the limit lasted                                                                                                                                                           |
| With the 2 s rule (three runs) | 360p on screen about 2.5–4.5 s after the limit started                                                                                                                                                                            |
| Rest of the limited period     | Not smooth. The relay's estimate swung between about 1.2 and 50 Mbps, so the engine kept selecting 720p again and sometimes returned to it. In one 40 s run the picture held for more than 150 ms in 55 of 80 half-second samples |
| Limit removed                  | Back on 720p, no further holds                                                                                                                                                                                                    |

The remaining stutter needs a limit on how soon the player climbs back up. The
fallback to LL-HLS ([Tiers](#tiers)) takes over when the picture stalls three
times within 30 s. Repeat these runs after upgrading `@moq/watch`.

## AV1

A ladder can list [AV1 rungs](../../services/transcode/README.md#av1) beside its
H.264 ones. The player uses them only in a browser that says it decodes AV1 **in
hardware** ([av1.ts](av1.ts)). Software decoding works nearly everywhere, but it
costs a phone or an old laptop more in battery and dropped frames than the smaller
stream saves.

- Both engines ask `navigator.mediaCapabilities.decodingInfo` about the 720p60
  rung and want `supported`, `smooth` and `powerEfficient`.
- The MoQ engine also wants `VideoDecoder.isConfigSupported` to accept
  `hardwareAcceleration: "prefer-hardware"`. On its own that is not enough:
  Firefox 157 accepts it with only a software decoder.
- Any other answer, an error, or no answer within 300 ms counts as no. The MoQ engine
  waits for it only when the catalog lists AV1, and the LL-HLS engine asks while it
  loads hls.js.

With hardware, an AV1 rung replaces the H.264 rung of its size, so the choice of
rungs and the quality menu look the same either way. The source stays. Without it,
the AV1 rungs are removed before an engine picks one. A stream with nothing but
AV1 keeps it, since the alternative is no picture.

`@moq/watch` would pick any rendition the browser can decode, so
[moq.ts](moq.ts) reads the catalog itself and hands it a copy without the others.
hls.js never moves between codecs by itself, so [hls.ts](hls.ts) removes levels as
soon as the playlist is read, and marks the rest as one codec set. Safari on an
iPhone plays the playlist natively and chooses for itself; it lists AV1 as playable
only on devices with a hardware decoder.

[web/e2e/av1.spec.ts](../e2e/av1.spec.ts) stubs the browser's answers and checks
which codecs reach a decoder, on both engines.

## Front row

A few viewers of a stream may watch its Stage room (#62) directly, as hidden
participants who only subscribe, for the lowest delay. The control plane caps
the seats per stream ([control](../../control/README.md#front-row)). Pass
`frontRow`, which `frontRowSeats` in `web/src/frontrow.ts` makes from the
control plane's endpoint:

- Every 5 s while not in the front row, the player asks whether the room is live
  with a seat free, and reports the answer as a `frontRow` event. The watch page
  shows a "Watch from the front row" button while it is `true`.
- `joinFrontRow()` takes a seat, or throws with the control plane's reason, such
  as `the front row is full`; the player then stays where it was. With a seat,
  [stage.ts](stage.ts) joins the room silently behind the picture on screen and
  takes over once a video plays, as LL-HLS does after stalls. MoQ closes then.
  If the room shows no picture within 10 s, the seat goes back.
- On stage the player shows each publisher's video side by side and plays their
  sound. `latency` is half the round trip to LiveKit plus the time frames wait in
  the jitter buffer, against a 300 ms target. It leaves out capture and encoding,
  which the MoQ reading includes. There is no wall clock.
- The player renews the seat every 10 s. `leaveFrontRow()`, a dropped
  connection, a seat that lapses, closing the player or leaving the page gives
  the seat back and starts MoQ again, with the same 1.5 s fallback to LL-HLS as at
  the start.

`make e2e` checks this in [web/e2e/frontrow.spec.ts](../e2e/frontrow.spec.ts):
with two seats, two viewers take them and play the room's video, a third sees no
offer, stays on MoQ and gets 409, and takes the seat the first one gives back.
The first viewer's QoE batch with tier `stage` is accepted.

## Cross-origin isolation

Serve pages that embed the player with `Cross-Origin-Opener-Policy: same-origin`
and `Cross-Origin-Embedder-Policy: require-corp`; `web/vite.config.ts` does. The
page then has `SharedArrayBuffer`, which gives the engine its smaller audio buffer.
Spike S3 saw audible playback about 270 ms behind without it, in the moq-dev demo
player. With this player on loopback, audible video ran about 12 ms later without
the headers (one run). Audio output delay was not measured.

## Adding an engine

An engine is an `EngineFactory` (see `player.ts`): it renders into the container,
starts playing, reports through `emit` and `playback` (picture moving or
stalled), and implements `setPaused`, `setAudio`, `wallClock` and `close`.
`moq.ts` is the only file that imports `@moq/watch`, `hls.ts` the only one
that imports hls.js, and `stage.ts` the only one that imports livekit-client.
