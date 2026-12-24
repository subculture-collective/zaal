# Packager

Serves each live stream as LL-HLS with every rendition, from the video the
transcoder already encoded. Spike S3 chose MediaMTX to cut the playlists, as a
stopgap until moq-dev's HLS export writes LL-HLS parts
([moq-dev/moq#10195](https://github.com/moq-dev/moq/issues/10195), still open on
2026-12-05; the pinned `moq export hls` writes classic HLS only).

## Run

```sh
make dev                      # relay, test pattern and web app
INGEST_AUTH=off make ingest   # in a second terminal; skips stream keys
make transcode                # in a third
make packager                 # in a fourth; the first run downloads MediaMTX
```

To check stream keys instead, see [ingest](../ingest/README.md#run).

Stream to ingest, then play
<http://127.0.0.1:4470/live.hang/index.m3u8> with hls.js (`lowLatencyMode`).
The playlist exists while the stream is live, from about 4 to 7 s after
publishing starts.

Name the streams to serve in `HLS_STREAMS`, which defaults to
`TRANSCODE_STREAMS` (there is no control plane yet to list them). Mark a stream
that gets no ladder `:source-only`, as for the transcoder:

```sh
make packager HLS_STREAMS="alice.hang partner.hang:source-only"
```

| Variable             | Default                 |
| -------------------- | ----------------------- |
| `RELAY_URL`          | `http://127.0.0.1:4480` |
| `RELAY_SIGNING_KEY`  | unset                   |
| `RELAY_SUBSCRIBE_TTL`| `720h`                  |
| `HLS_LISTEN`         | `127.0.0.1:4470`        |
| `MEDIAMTX_HLS_PORT`  | `4471`, loopback        |
| `MEDIAMTX_SRT_PORT`  | `4472` UDP, loopback    |
| `MEDIAMTX_RTMP_PORT` | unset: no AV1 rungs     |
| `MOQ_BIN`            | `.tools/bin/moq`        |
| `MEDIAMTX_BIN`       | `.tools/bin/mediamtx`   |
| `MEDIAMTX_METRICS_ADDR` | unset: no metrics    |

A relay that needs [tokens](../../control/README.md#relay-sessions), as the
managed one does, takes `RELAY_SIGNING_KEY`: `packager.sh` signs a token that
may only subscribe to the streams it was given, for `RELAY_SUBSCRIBE_TTL`.
Restart the packager before that runs out.

Each stream's playlist is at `<origin>/<name>.hang/index.m3u8`. To have the
control plane hand that to viewers, set its
`HLS_URL=http://127.0.0.1:4470/{broadcast}/index.m3u8`.

MediaMTX is pinned by version and SHA-256 in
[scripts/install-mediamtx.sh](../../scripts/install-mediamtx.sh). Its settings
are in [mediamtx.yml](mediamtx.yml); everything but SRT in and HLS out is off,
including its MoQ server; `MEDIAMTX_RTMP_PORT` turns RTMP on. `MEDIAMTX_METRICS_ADDR` turns on its Prometheus
metrics (`/metrics`: HLS muxers and sessions, paths, bytes); any address may read
them, so the listen address and the firewall decide who can. See [deploy/monitoring](../../deploy/monitoring/README.md).

## How it works

For each rendition of a live stream:

```
relay ── moq export fmp4 ── packager ── ffmpeg -c copy ──SRT──▶ MediaMTX ──▶ packager ──▶ player
```

- The packager reads the stream's catalog and `<name>/transcode.hang`, and keeps
  one copy running for the source and for each rung. The stream's sound goes with
  the source. Nothing is decoded or encoded.
- MediaMTX cuts each copy into 1 s segments with 333 ms parts, with blocking
  playlist reload and preload hints. It serves one rendition per path, so the
  packager writes the multivariant playlist: the source, the rungs from the
  tallest down, and the sound as an audio group. It waits up to 10 s after the
  source is ready for every rung, because players read this playlist once.
- The packager proxies MediaMTX's media playlists, parts and segments, and moves
  their times onto MoQ's clock.

[AV1 rungs](../transcode/README.md#av1) go to MediaMTX over RTMP instead of SRT,
because MPEG-TS has no agreed way to carry AV1. Set `MEDIAMTX_RTMP_PORT` to a free
loopback port to serve them; without it the playlist leaves them out. A player
that has no AV1 at all skips those variants by their `CODECS`.

RTMP counts milliseconds, so AV1 parts differ in length by a millisecond (333 and
334 ms at 30 fps), and MediaMTX warns that this breaks iPhones. An iPhone plays the
playlist itself and takes AV1 only with a hardware decoder (iPhone 15 Pro and
later). None has been tried: check one before turning the rungs on for viewers.

The copy goes through fragmented MP4, not the MPEG-TS of spike S3, because
`moq export ts` cannot pick one rendition and the ladder's catalog lists several.
One fragment a frame keeps the export from holding a whole group.

### Times

MediaMTX starts each path's timestamps wherever it joined, and dates segments by
when their data arrived. Renditions would sit on different timelines, so a
rendition switch would jump, and `EXT-X-PROGRAM-DATE-TIME` would not be the
capture time.

To correct this, the packager fetches the newest keyframe of a rendition from the
relay and finds the same bytes in one of MediaMTX's parts. The difference between
the two timestamps is added to every part and segment of that path, so all
renditions and the sound share MoQ's presentation timeline.
`EXT-X-PROGRAM-DATE-TIME` is rewritten as the catalog's `sync.clock` plus that
time, which is the capture time [web/player/clock.ts](../../web/player/clock.ts)
computes for the MoQ player. A rendition is served only after this, and it is
done again when MediaMTX restarts its muxer.

A still picture gives several identical keyframes, so the part's date has to fit the
keyframe's capture time: at most 0.5 s before it or 1.5 s after. The clock of a
publisher whose first frame was late runs ahead for the whole stream, so there no
date fits. Then a keyframe found in one part alone is used, once a second one gives
the same difference. That takes one or two seconds longer.

If a publisher gives no clock, or one more than an hour from now (WHIP from
OBS 33, see [ingest](../ingest/README.md#capture-wall-clock-time)), the dates
stay MediaMTX's arrival times.

### When a transcoder fails

`moq export` ends with the publisher it reads, even when a
[standby](../transcode/README.md#standby) carries the same rung on. The packager
then keeps that rung's copy into MediaMTX open and starts another export for it. The
copy goes on at the first keyframe it does not have yet, with nothing in between: at
most about 1.2 s of the rung is missing, and its playlist, segment names and times
continue. A player only sees new parts come late.

Three cases still end the copy and start a new one, as every failure did before:

- No transcoder has a new keyframe within 3 s of the export's end.
- The new export's header differs, for example because the standby uses another
  encoder. Its pictures may not decode after the old ones.
- More than 5 s of the rung are missing. That is the case without a standby, where the
  relay takes 10 s to give up the failed transcoder.

**A new copy is hard on players.** Its playlist answers 404 for 3–5 s and then counts
from the start again, under other segment names. hls.js 1.7.4 does this with it:

- On a 404 it moves to another rendition, but only to one with no error since that
  rendition last played. Everyone who joins in a stream's first seconds gives them all
  one: MediaMTX fills a young playlist with `EXT-X-GAP` segments, hls.js reports each as
  `fragGap`, and by default these marks never expire. So when both rungs end, a viewer
  who joined early has nowhere to go, although the source rendition is fine.
- It then asks for the rungs again, and finds segment numbers that it knows with other
  segments under them. That is `levelParsingError` ("media sequence mismatch"). It is
  never retried, and with nowhere to go it is fatal: hls.js stops for good.

A restart of the packager or of MediaMTX does this to every rendition at once. The
[player](../../web/player/README.md#when-the-packager-restarts) then loads the stream
again itself; another HLS player stops for good.

### Stream end

The multivariant playlist returns 404 within a second of the publisher leaving, and a
rung's own up to 3 s later, because at first that looks like a failed transcoder. The
ingest gateway withdraws the broadcast at once. A publisher that keeps its finished
broadcast readable (`moq import srt` does for 30 s without `--linger 0s`) makes
the packager try it again about every 4 s, logging a start and a stop each time,
until it goes.

A copy that fails is started again within about a second. If it fails again before it has
run for 10 s, the packager waits 2 s, then 4, 8, 16 and at most 30 s, because a catalog
can list a track that does not exist. A copy that has run for 10 s, or a stream that went
and came back, starts at once.

## Latency

Measured on the production server on 2026-12-05 with [latency.mjs](latency.mjs): a 720p30 stream
with the wall clock burned in as a barcode, published over SRT through the ingest
gateway, transcoded with VA-API, packaged, and played by hls.js 1.7.4 in
headless Chromium with `lowLatencyMode` and otherwise default settings.
Everything ran on one host. The load average was about 13. Each row is about 900
frames over 30 s.

| Rendition       | Glass to glass, median (max) | Playlist date minus burned clock, median | Start-up | Stalls |
| --------------- | ---------------------------- | ---------------------------------------- | -------- | ------ |
| 720p (source)   | 2399 ms (2400)               | 69 ms                                    | 242 ms   | 0      |
| 480p            | 2031 ms (2032)               | 69 ms                                    | 339 ms   | 0      |
| 360p            | 1346 ms (1347)               | 69 ms                                    | 166 ms   | 0      |
| hls.js's choice | 1394 ms (1395)               | 68 ms                                    | 164 ms   | 0      |

Within one playback the delay barely moves, but hls.js settles anywhere in a
band from one start to the next: across three runs that day every rendition fell
between 1.3 and 2.4 s. Most figures are under the plan's 2–4 s for this tier. A
player over a real network or a CDN will sit further behind. Through our own
[edge](../../deploy/hlsedge/README.md#measured), here and on a second machine, it
does not; a commercial CDN has not been measured.

To measure again, with the four `make` targets above running (ingest with
`INGEST_AUTH=off`):

```sh
cd web && npm ci && npx playwright install chromium && cd ..
node services/packager/latency.mjs http://127.0.0.1:5180 \
  http://127.0.0.1:4470/live.hang/index.m3u8 \
  "srt://127.0.0.1:4481?mode=caller&latency=120000&streamid=live.hang" /tmp/llhls
```

## Test

`make check` runs the unit tests. `make e2e` runs
[web/e2e/hls.spec.ts](../../web/e2e/hls.spec.ts), which publishes a stream,
transcodes and packages it, and checks that:

- the multivariant playlist lists the source, both rungs and the sound;
- each video rendition holds the exact bytes the relay carries, dated within
  2 ms of the keyframe's capture time, and the sound has the relay's timestamps;
- hls.js in low-latency mode plays it no more than 4 s behind capture through
  rendition switches, and every rendition dates the burned-in clock alike, to
  within a frame (and within 300 ms of it);
- the playlist goes away when the publisher stops.

That test runs after the other e2e tests, because its encoding disturbs the ones
that time a clock burned into the picture (run it alone with
`npx playwright test e2e/hls.spec.ts --no-deps`). The packager's three ports
start at `E2E_HLS_PORT` (default `E2E_CONTROL_PORT` + 8, which is 4510).
[web/e2e/fallback.spec.ts](../../web/e2e/fallback.spec.ts) runs a second packager
on the next three ports, and a relay proxy on the one after.
[web/e2e/av1.spec.ts](../../web/e2e/av1.spec.ts) packages a ladder with an AV1 rung,
on four ports from `E2E_AV1_PORT` (default `E2E_CONTROL_PORT` + 30).

### Native Safari playback (#561)

Serve [the diagnostic page](test/native.html) over HTTPS on a test host.
Press **Play probe** and keep the video visible for three minutes. The page
shows a JSON line every five seconds and on playback or visibility changes.
It leaves the results on screen. Reload for another run.

- By default the video uses the public Zaal probe.
- For the local comparison, proxy `/hls/probe.hang/` on the test host to
  `http://127.0.0.1:4707/probe.hang/` on the production server, preserving the query string
  for blocking playlist reloads. Add `?local` to the page URL.
- With [signed URLs](../../deploy/hlsedge/README.md) on, the public probe needs a
  token: add `?url=` and the `hls_url` that
  `https://zaal.subcult.tv/api/session?broadcast=probe.hang` returns, with the
  site's address in front and encoded for a URL.
- For the visibility control, add `?autoplay` instead. Let the muted video
  start, switch tabs for 15 seconds and return. Check the pause event,
  media time and frame callbacks against the visibility changes.

On the Mac workstation with Safari 27.2 on 2026-12-18 UTC, the same 1280×720 source
played continuously after pressing Play. All 36 samples per run showed a
visible, focused tab with buffered video, advancing frames and no media error.

| Route | Start UTC | First playing event | Frame callbacks in 180 s |
|---|---|---:|---:|
| Public HTTPS | 01:48:39 | 1.384 s | 5,361 |
| Local HTTPS | 01:51:42 | 0.155 s | 5,397 |

In a separate muted autoplay run at 01:54:51 UTC, Safari paused when the
tab became hidden. Media time stayed at 12.209 s across three hidden samples
despite buffered video and `readyState` 4. Returning to the tab resumed
playback without a reload. This reproduces a stationary picture, but the
original run did not record visibility. Its cause remains uncertain.
The evidence supports keeping the current packager settings.

At 01:55:34 UTC the public probe also played on the Mac workstation with hls.js 1.7.4
using the player’s low-latency settings. The 60-second run recorded 1,758
frame callbacks at 1280×720, with advancing frames in every sample.

## Limits

- Apple’s Media Stream Validator was unavailable on the Mac workstation. The playback
  checks cover the source-only probe. Playlist conformance remains unverified.
- No `EXT-X-RENDITION-REPORT`, and media sequence numbers differ between
  renditions. hls.js switches correctly; Safari's behaviour is unknown.
- Every rung of a packaged stream is encoded for as long as the stream is live,
  whether or not anyone watches, because the packager reads them all.
- At most 16 renditions of a stream are served, as in the
  [recorder](../recorder/README.md#limits).
- The segment settings assume 1 s keyframes. H.264 with AAC has been tested from
  SRT ingest and `moq import ts`, and H.264 with Opus from a
  [browser](../../web/src/golive/README.md) (`make e2e`, hls.js in Chromium);
  WHIP has not. An RTMP stream played too (a manual check, without a ladder).
- MediaMTX warns when a part's duration changes, which it says iOS clients reject.
  It did for RTMP, whose timestamps are whole milliseconds (333 to 334 ms), and
  for a browser, whose camera frames are not evenly spaced (372 to 431 ms). An SRT
  run did not. This concerns iPhones that play the playlist themselves, those too
  old for Media Source; the others use hls.js. No iPhone has been tried.
- No access control on the HLS itself: anyone who can reach the packager can
  watch, token or not. The [edge](../../deploy/hlsedge/README.md) in front checks
  tokens and spares the packager the crowd; it is off by default.
