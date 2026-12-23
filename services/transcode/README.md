# Transcoder

Publishes a rendition ladder for each live stream. Spike S3 chose
`moq transcode` with VA-API, so the transcoder is [transcode.sh](transcode.sh),
which keeps one `moq transcode` process running per stream.

## Run

```sh
make dev         # relay, test pattern and web app
make ingest      # in a second terminal
make transcode   # in a third; the first run builds moq, which takes some minutes
```

Stream to ingest, then open
<http://127.0.0.1:5180/?broadcast=live.hang/transcode.hang>.

Name the streams to transcode in `TRANSCODE_STREAMS` (there is no control plane
yet to list them). `:source-only` marks a stream that gets no transcoder, so no
`<name>/transcode.hang` exists and viewers watch `<name>` itself:

```sh
make transcode TRANSCODE_STREAMS="alice.hang partner.hang:source-only"
```

| Variable            | Default                                                 |
| ------------------- | ------------------------------------------------------- |
| `RELAY_URL`         | `http://127.0.0.1:4480`                                 |
| `TRANSCODE_ENCODER` | `auto`: hardware first (VA-API on the production server), else OpenH264 |
| `MOQ_BIN`           | `.tools/bin/moq`                                        |
| `TRANSCODE_STANDBY` | `0`; `1` for each of two transcoders of the same streams, see [Standby](#standby) |
| `TRANSCODE_METRICS_DIR` | unset: no metrics                                   |

A transcoder waits for its stream, ends with it, and is started again a second
later. A transcoder that fails is also restarted, and logs its exit status; that
includes one started before the relay is up.

`moq transcode` serves no metrics. With `TRANSCODE_METRICS_DIR` set to
node-exporter's textfile collector directory, `transcode.sh` keeps a
`switchtv_transcode_<name>.prom` file there for each stream:
`switchtv_transcode_up` (1 while `moq transcode` runs) and the counts of starts and
failed exits. It removes the files when it stops. See [deploy/monitoring](../../deploy/monitoring/README.md).

It connects over QUIC only. With the CLI's WebSocket fallback on, a transcoder
launched just before the relay came up connected over WebSocket and moved to
QUIC about 9 s later; everyone watching a rung at that moment stopped receiving
it.

## The ladder

`<name>/transcode.hang` has a hang catalog that lists the rungs this process
encodes and refers to the source's own video and audio in `<name>`. Nothing is
copied. A rung is decoded and encoded only while someone watches it.

| Source | Video in the catalog                                        |
| ------ | ----------------------------------------------------------- |
| 1080p  | 1080p (source), 720p 3.5 Mbps, 480p 1.5 Mbps, 360p 0.8 Mbps |
| 720p   | 720p (source), 480p, 360p                                   |

A rung taller than the source is left out. A rung of the source's own height is
added only when the source is known to use more bits than the rung, so a 720p
source above 3.5 Mbps is listed with a second, re-encoded 720p.

## Standby

A second `transcode.sh` with the same streams takes over when the first one fails.
Give both `TRANSCODE_STANDBY=1`, and run the second on another machine if a lost
machine should be covered too:

```sh
TRANSCODE_STANDBY=1 services/transcode/transcode.sh live.hang   # on each
```

Both publish `<name>/transcode.hang`, and the relay sends every viewer to one of
them. Rungs are encoded only while someone watches, so the other one encodes
nothing. When the first is gone, the relay announces the ladder again from the
second, and the player follows, on the same rung. A rung's group number is the
source group's start time, so both transcoders give the same second the same number
and nothing has to be kept in step between them.

`TRANSCODE_STANDBY=1` changes two things:

- **Cost.** Of two publishers of a name the relay serves the cheaper one, and the
  newer one at equal cost. Each `moq transcode` is given its start time as its cost
  ([`moq-transcode-cost.patch`](../../scripts/moq-transcode-cost.patch)). The one
  that has run longest serves, and one that comes back after a failure waits behind
  the other. Without this it would take the viewers back and break the picture a
  second time. Two machines whose clocks differ can still do that if the second one
  started within that difference.
- **Idle timeout.** A failed transcoder says nothing to the relay. The relay stops
  using it once it has been silent for 0.6 of the connection's idle timeout: 6 s with
  the default of 10 s, 0.6 s with the 1 s set here. A network that drops everything
  between a transcoder and the relay for that long also causes a switch.

What the relay notices:

| Failure | Noticed |
| ------- | ------- |
| The process is killed or crashes | after 0.6 s of silence |
| Its machine or network is lost | after 0.6 s of silence |
| The whole process hangs | after 0.6 s of silence |
| Only its encoder hangs, and the process still answers the relay | **not at all**, going by the relay's code (not tested): viewers of its rungs stay frozen until it is restarted |

Measured 2026-12-23 on the production server: a 1080p30 source, VA-API, loopback, one
player in Chromium held on each rendition. The pause is the longest time a rung's
picture stood still. The source rendition does not come from the transcoder, and it
never paused for more than 0.3 s.

| Failure | Viewers | One transcoder | With a standby |
| ------- | ------- | -------------- | -------------- |
| Killed (SIGKILL) | MoQ | 1.10–1.15 s, once, same rung (load average 16, 27) | 0.42–0.70 s, once, same rung (26, 43) |
| Killed (SIGKILL) | LL-HLS | 8.2–8.3 s, then the source rendition (19, 23) | 0.07–0.12 s, but moved to the source rendition after 2.1–2.4 s (20, 20); **12.4–12.5 s** on GitHub's runner (0.4) |
| Every packet dropped, as when its machine is lost | MoQ | no picture again in the 25 s watched (18) | 0.60–0.89 s, once, same rung (17, 21) |
| Process stopped (SIGSTOP) | MoQ | not measured | 0.62–0.68 s, once, same rung (18) |

With MoQ viewers, only the group (1 s) in which the switch happened was missing from
the rungs. With LL-HLS viewers alone two were, because nobody asked for the rungs until
the packager did. After that every rendition had the same groups, 30 pictures each.
A transcoder killed on its own is back after 1 s, so MoQ viewers barely need the
standby for that; it matters for LL-HLS and for a lost machine.

**The standby does not reliably help LL-HLS viewers yet.** In the runs on the production
server hls.js left the rung for the source rendition at once. On GitHub's runner two of three
viewers stayed on the rung and stood still for 12.4 s, longer than without a standby. What
decides between the two is not known yet (#87).

An LL-HLS viewer leaves the rung because the [packager](../packager/README.md) copies
each rung with `moq export`, which ends with the publisher it was reading. The
packager then starts a new copy, and the rung can be played again 4–5 s after the
failure, or 12–13 s without a standby.
A viewer whose connection is too slow for the source rendition can stall there; that
was not measured.

Not tested: two machines, since every run above was on one, and a failure with
viewers behind a real network.

The standby costs almost nothing while it waits. Over 60 s with a 1080p30 source:

| | Processor | Memory of its own | GPU |
| --- | --- | --- | --- |
| Standby, nobody watching (load average 87) | 0.2% of a core | 17 MiB | not opened |
| Standby, every rung watched (load average 49) | 0.2% of a core | 17 MiB | not opened |
| Active, every rung watched (same run) | 8% of a core | 124 MiB | encoder 28%, decoder 13% |

On one machine the two must not share `TRANSCODE_METRICS_DIR`, because each writes the
same file for a stream.

## Keyframes

Every source group becomes the rung group with the same sequence number, opened
by an IDR, and the rungs have no B-frames. So the groups are 1 s, closed and
aligned **when the streamer sends 1 s keyframes**, as
[ingest](../ingest/README.md#streamer-settings) asks. The transcoder does not
re-key: a source with 4 s keyframes gives 4 s groups in every rung. The source
rendition is the streamer's own encoding, B-frames included.

## Which `moq`

The transcoder uses the same `moq` as ingest:
[scripts/install-moq.sh](../../scripts/install-moq.sh) builds moq-dev at
`650aae7`, the commit spike S3 ran, with `transcode,openh264`, together with
the relay. The player keeps the 0.6.6 release.

| Build (checked 2026-12-04 on the production server)                 | Result                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| moq-cli 0.14.20 release binary                      | no `transcode` command (an opt-in cargo feature)                                      |
| tag `moq-cli-v0.14.20` built with `transcode,vaapi` | exits on the first stream: `vaapi emitted no usable parameter sets` (AMD Radeon iGPU) |
| `650aae7` built with `transcode,openh264`           | works with the pinned relay, CLI subscriber and `@moq/watch` over `moq-lite-06`       |

Replace it with a pinned release once one transcodes on the production server and carries the
ingest clock fixes.

## Test

- `make check` runs [transcode.test.mjs](transcode.test.mjs): how the script
  drives `moq`, source-only streams included. It needs no build.
- `make e2e-transcode` runs [ladder.e2e.mjs](ladder.e2e.mjs) against a real
  relay with a 720p and a 1080p source: the catalogs, group boundaries by
  sequence number and live, 30 frames and one IDR per 1 s group, I and P
  pictures only, source-only, and a stream that ends and returns. It needs a
  hardware encoder, so GitHub Actions does not run it. Its relay uses port
  `TRANSCODE_PORT` (4500).
- `make e2e-failover` runs [failover.e2e.mjs](failover.e2e.mjs): with a standby, it
  kills the active transcoder, or cuts it off from the relay, while a player in
  Chromium watches each rendition over MoQ. Each may stall once, for less than 2 s, and
  must keep its rung, and the groups afterwards must line up. It encodes in software,
  and GitHub Actions runs it. It uses six ports from `FAILOVER_PORT` (4640), and Vite
  refuses to start it beside `make dev`.
  [failover.mjs](failover.mjs) runs one such failure by hand and prints what each
  viewer saw, on MoQ or LL-HLS.

## Added latency

Measured 2026-12-04 on the production server, VA-API, loopback, load average 7–15 on 24 cores.
The limit is 250 ms.

| Source                               | Rung frame arrives after the source frame (median / p95 / max) | Glass to glass, source tile | Glass to glass, rung tiles | Added                                                    |
| ------------------------------------ | -------------------------------------------------------------- | --------------------------- | -------------------------- | -------------------------------------------------------- |
| 720p30 test pattern over `import ts` | 4 / 5 / 10 ms                                                  | 145–146 ms                  | 145–146 ms                 | 0 ms: every tile showed the same frame in 6 of 6 samples |
| 1080p30 over SRT ingest              | 4–5 / 6 / 9 ms                                                 | 244–262 ms                  | 261–278 ms                 | 0 ms in 4 samples, 33 ms (one frame) in 2                |

Glass to glass is spike S1's burned-in clock, read from screenshots of muted
players; every rendition was watched at once, so all rungs were encoding.

To repeat it, with `make dev` and `make transcode TRANSCODE_STREAMS=test.hang`
running:

```sh
node services/transcode/latency.mjs http://127.0.0.1:5180 http://127.0.0.1:4480 test.hang /tmp/shots
```

Spike S3 saw the 360p rung's statistics graph fall to zero between bursts in
the moq-dev demo player. That did not happen here with the pinned `@moq/watch`:
every tile took in bytes in all fifty 200 ms windows, and a CLI subscriber got
a rung frame every 33 ms (longest gap 40 ms). The demo player was not rerun, so
the cause of its graph is still unknown.

## Aged-out groups

A subscriber that joins a rung nobody is encoding, such as the
[recorder's](../recorder/README.md) `moq export fmp4`, asks for the groups
from its `--max-delay` behind the live edge. The transcoder serves those
by fetching the matching source groups. A rung's group keys are timestamps in
microseconds, and the source no longer holds the oldest of them, so it answers
`old`. The pinned `moq` refused only the one key that failed and then fetched
the key one microsecond lower, logging `transcode fetch failed err=old` each
time: about 1,500 warnings a second, until the export ended (#137).
[`moq-transcode-old.patch`](../../scripts/moq-transcode-old.patch) refuses
every key from the fill's floor through the failed one together, since a key
below an aged-out key is older still. It logs that refusal at debug level:
it is the source's answer, not a failure. A live join still asks once for the
gap below each new group, which is one refusal a second per rung.

To reproduce, run a relay, the test pattern and `transcode.sh` on a stream,
wait 8 s, then export its 360p rung for 10 s and count the warnings:

```sh
moq --connect http://127.0.0.1:4480 --broadcast live.hang/transcode.hang \
  export --video-name video/360p --audio off fmp4 >/dev/null
```

Without the patch that gave 15,730 warnings in 10 s. With it there were none,
and with `RUST_LOG=moq_transcode::rung=debug`, 12 refusals. `make e2e-record`
checks the count across the recorder's restarts.

## Limits

- **Software encoding is OpenH264, not x264** (`moq transcode` has no x264), and
  it skips pictures: in a 30 s run with `TRANSCODE_ENCODER=software` (load
  average about 19), keyframes stayed aligned at 1 s but 4 of 31 groups at 480p
  and 7 of 31 at 360p held 27–29 frames instead of 30.
- How many ladders one machine carries is measured with
  [ladders.mjs](../../tools/load/ladders.mjs), and only up to five on the
  production server (2026-12-23, load average 71–83, a 1080p30 source at
  6 Mbit/s): four lost no frames, and the fifth lost 4% of one rung. The
  encoder was then busy 53% of the time, 10% for each ladder, so it was not
  what ran out. The table above has 28% for one ladder; why that differs
  was not looked into.
- Fetching a past group of a rung that nobody had watched returned `not found`.
  Live playback is not affected; rewind or recording from rungs would be.
