# Load test

Synthetic viewers on a local stack of its own, split between the MoQ and LL-HLS
tiers, with a few real browsers measuring latency, and a report.

## Run

```sh
make load                                                  # 10 streams, 1,000 viewers
make load LOAD_ARGS="--streams 2 --viewers 100"
```

On a shared host, keep it with the other batch work:

```sh
systemd-run --user --scope -p Slice=batch.slice make load
```

`make load` builds what the test needs (the pinned `moq` and `moq-relay`,
MediaMTX, Playwright's Chromium and the [headless viewer](viewer/src/main.rs)),
then [load.mjs](load.mjs):

1. starts a relay that refuses anonymous sessions, its auth server and a new
   signing key, all on loopback;
2. publishes `load-1.hang` … `load-N.hang`: 720p30 test pictures with the wall
   clock burned in as a barcode, one x264 encoder each, through `moq import ts`;
3. starts the [packager](../../services/packager/README.md) for them, source
   rendition only, and the web app's server for the browsers' pages;
4. starts the viewers over the ramp, lets them settle for 5 s, measures, and
   stops everything it started.

The report is printed and written to `report.md` and `report.json` in
`.tools/load/<start time>/`, beside the processes' logs and the run's signing key.
It exits with status 1 if a process of the stack died or a viewer never got media.

| `LOAD_ARGS`                                          | Default                       | Meaning                                                     |
| ---------------------------------------------------- | ----------------------------- | ----------------------------------------------------------- |
| `--streams`                                          | 10                            | Publishers                                                  |
| `--viewers`                                          | 1000                          | Headless viewers, spread evenly over the streams            |
| `--hls-share`                                        | 0.5                           | Share of them on LL-HLS; the rest are on MoQ                |
| `--browsers`                                         | 2                             | Browser viewers per tier, beyond `--viewers`                |
| `--duration`                                         | 60                            | Seconds measured                                            |
| `--ramp`                                             | 30                            | Seconds over which the viewers start                        |
| `--bitrate`                                          | `3M`                          | Video bitrate of each stream                                |
| `--size`, `--fps`, `--audio-bitrate`, `--audio-rate` | `1280x720`, 30, `128k`, 48000 | The rest of its encoding; the height is a multiple of 36    |
| `--moq-buffer`                                       | 300                           | Media a headless MoQ viewer is taken to buffer, ms          |
| `--hls-buffer`                                       | 1000                          | The same on LL-HLS                                          |
| `--port`                                             | 4800                          | First of six ports: relay, auth, web, HLS, two for MediaMTX |
| `--out`                                              |                               | Report directory                                            |
| `--control`                                          |                               | controld's URL; see [Fallback and QoE](#fallback-and-qoe)   |
| `--metrics`                                          | off                           | Relay and packager metrics on the two ports after the six   |
| `--hold`                                             | off                           | Keep the stack up for viewers from elsewhere, below         |
| `--listen`                                           | `127.0.0.1`                   | Address of the relay and the packager                       |
| `--relay-workers`                                    | shared                        | The relay's `[runtime] workers`: a count, or `auto`         |

## Several machines

`make load-fleet` starts viewers on several machines at once and puts their figures
in one report. It starts no streams: it watches what it is pointed at.

```sh
make load-fleet FLEET_ARGS="--host local=3 --host load-2 --host load-3=2 --viewers 5000 --targets targets.json"
```

A host is `local` or anything `ssh` takes without asking for a password, with its
share of the viewers after `=` (1 without). It needs Linux on x86-64, a shell, and a glibc
no older than the one the worker was built with. [fleet.mjs](fleet.mjs) copies the
[worker](viewer/src/worker.rs) to a new directory under `--remote-dir`, runs it with
its stdin held open through SSH, and the directory is removed when it ends. Nothing is
installed, and no port is opened.

The viewers stop when the run ends or on Ctrl-C, which still gives a report; a second
Ctrl-C leaves without one. A worker also stops by itself when its stdin closes, which is
at once if the coordinator is killed, or when nothing came through it for 15 s, as when
the network is cut.

### What to watch

`--relay URL` and `--broadcast NAME`, each as often as needed, make a MoQ target of
every broadcast on every relay, with the token in `LOAD_TOKEN` if the relay asks for
one. `--hls URL` adds an LL-HLS playlist. A `--targets` file says more:

```json
{
  "moq": [
    { "url": "https://relay-1.example", "broadcast": "load-1.hang", "token": "…" },
    {
      "url": "https://relay-2.example",
      "broadcast": "load-1.hang",
      "token": "…",
      "hosts": ["load-2"]
    }
  ],
  "hls": [{ "url": "https://cdn.example/load-1.hang/index.m3u8" }]
}
```

Viewers are spread evenly over the targets of their tier. A target listed twice gets
twice as many, and one with `hosts` is watched from those only. A viewer that loses its
stream joins again after `--retry` seconds, on the next target with the same broadcast,
so a relay that dies shows as errors, rejoins and stalls rather than as missing viewers.
`leadMs` on a target is how far its capture clock runs ahead of its pictures
([The figures](#the-figures)). `"tlsRoot"` beside `moq` and `hls` holds the PEM of a test
CA, for relays whose certificate no browser would take.

For a stack to point it at, `--hold` keeps `make load`'s up until Ctrl-C, without
viewers, and writes its `targets.json`, tokens included:

```sh
make load LOAD_ARGS="--hold --listen 192.0.2.10 --streams 1 --size 640x360 --fps 15 --bitrate 100k --audio-rate 16000 --audio-bitrate 24k"
```

| `FLEET_ARGS`                   | Default                           | Meaning                                                                                                                                         |
| ------------------------------ | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `--host`                       | `local`                           | A machine and its weight, `name=weight`; repeatable                                                                                             |
| `--viewers`                    | 1000                              | Viewers in all                                                                                                                                  |
| `--hls-share`                  | 0.5 if both                       | Share of them on LL-HLS                                                                                                                         |
| `--ramp`                       | 30                                | Seconds over which they start, on all machines alike                                                                                            |
| `--settle`                     | 5                                 | Seconds after the last start until measuring                                                                                                    |
| `--duration`                   | 60                                | Seconds measured                                                                                                                                |
| `--moq-buffer`, `--hls-buffer` | 300, 1000                         | As for `make load`                                                                                                                              |
| `--give-up`                    | 5                                 | Seconds without media until a viewer joins again                                                                                                |
| `--retry`                      | 1                                 | Seconds before it does, or `never`                                                                                                              |
| `--per-socket`                 | 1                                 | MoQ viewers to a UDP socket; each has a QUIC connection of its own                                                                              |
| `--at`                         |                                   | `<seconds>=<command>`: a shell command to run that long into the measured part, such as one that kills a relay; repeatable. The report lists it |
| `--source`                     | `local`                           | The machine whose clock dates the pictures: the publisher's                                                                                     |
| `--remote-dir`                 | `/tmp`                            | Where the worker goes                                                                                                                           |
| `--worker`                     | the build's                       | Another binary, such as one built for an older glibc                                                                                            |
| `--out`                        | `.tools/load/fleet-<start time>/` | Report directory                                                                                                                                |

### Its report

`report.md`, also printed, and `report.json` have the viewers started and failed,
start-up and latency (p50, p95, p99), stalls, freezes and rejoins for each tier in total,
from each machine, and on each server when there are several. Workers send whole
distributions, which are added up before a percentile is read. `timeline.jsonl` has
the counts for each machine and server every second, to see a failure and the recovery
from it. The exit status is 1 if a viewer never got media or a machine was lost.

Latency needs one clock. The coordinator pings every worker through SSH at both ends of
the run, takes the quickest reply of each, and corrects each machine by its offset from
`--source`. The report gives that offset and its error, at most half the round trip plus
half the drift between the two readings. It needs no NTP.

### Sizing the load machines

What 1,000 viewers took of a load machine on 2026-12-23, an Intel i5-2310 with 4 cores
from 2011 on gigabit Ethernet, watching one stream:

| Viewers and stream                      | Worker's cores | Machine's cores | Memory   | Files | Received   |
| --------------------------------------- | -------------- | --------------- | -------- | ----- | ---------- |
| MoQ, 360p15 at 124 kbit/s, 16 kHz sound | 2.9            | 3.8             | 890 MB   | 1,000 | 160 Mbit/s |
| MoQ, 360p30 at 152 kbit/s, 48 kHz sound | 4.0            | 5.4             | 950 MB   | 1,000 | 210 Mbit/s |
| MoQ, 720p30 at 3.1 Mbit/s, 48 kHz sound | 7.6            | 13              | 2,800 MB | 1,100 | 3.6 Gbit/s |
| LL-HLS, 360p15 at 124 kbit/s            | 0.7            | 1.8             | 220 MB   | 2,800 | 260 Mbit/s |
| LL-HLS, 720p30 at 3.1 Mbit/s            | 1.6            | 6.5             | 430 MB   | 3,200 | 3.6 Gbit/s |

These are from runs of 200 to 1,500 viewers. The machine's cores include the kernel's
work and the few tenths of a core that the machine spent on other things. A Ryzen 9
9900X took 1.5 cores for the worker of the first row. For a run:

- **Cores**: a MoQ viewer wakes up for every frame of picture and sound, so a stream with
  fewer frames is cheaper as well as one with fewer bits; the first row's has 31 a
  second, the second's 77. Leave a quarter of a machine's cores free: past that its own
  delays are measured as latency.
- **Bandwidth** is the stream's bitrate and a sixth more at 3 Mbit/s, where a gigabit
  link is full before 280 viewers. Small frames and parts cost more: a third on MoQ and
  as much again on LL-HLS at 124 kbit/s.
- **Files**: one to a MoQ viewer and two or three to an LL-HLS one. The worker raises its
  soft limit to the hard one by itself, which is 524,288 on Debian; where `ulimit -Hn`
  shows less than three times the machine's viewers, raise `nofile` in
  `/etc/security/limits.conf`.
- **Ports**: a MoQ viewer has one of the machine's 28,232 (`net.ipv4.ip_local_port_range`).
  For more viewers widen the range, or put several to a socket with `--per-socket`.
- **Socket buffers**: viewers that share a socket share its buffer. With `--per-socket`
  above 1, raise `net.core.rmem_max`, 212,992 bytes on Debian, to 8 MB or so. The
  report's UDP drops count the whole machine's, a relay's on it included.

A report's second table shows whether the machines kept up. Where the latencies from two
machines agree, the delay is on the servers' side of them.

The relay needs as much thought. With its default shared runtime it has one UDP socket,
and under 2,000 MoQ viewers it dropped 190,000 datagrams, lost the publisher's stream and
left 415 viewers without media. With one worker to a core, each with a socket of its own
(`--relay-workers 8` for `make load`, `[runtime] workers` in its configuration), the same
machine started 5,000 without a failure.

### What a relay carries

[relay-cost.sh](relay-cost.sh) samples one relay's processor time and the bytes it sends
once a second, and prints Gbit/s for each thread it kept busy. Run it on the relay's machine
during the measured part of a fleet run, against a stack with `--metrics`:

```sh
make load LOAD_ARGS="--hold --metrics --streams 1 --relay-workers 1"
make load-fleet FLEET_ARGS="--viewers 200 --hls-share 0 --targets .tools/load/<start time>/targets.json"
tools/load/relay-cost.sh 4800 http://127.0.0.1:4806/metrics 20 samples.tsv
```

Measured on 2026-12-23 with one 720p30 stream at 3 Mbit/s, on a machine with 24 threads (Ryzen 9
9900X) that others were using too. "Busy" is the relay's own processor time over 20 seconds.
Figures are bytes of media; the wire carries 1.14 times as much. Two runs for each count, except
where the table says otherwise:

| Relay workers | Viewers                       | Where the viewers ran | Media, Gbit/s | Threads busy | Gbit/s for each busy thread | Load average | Picture                                                     |
| ------------- | ----------------------------- | --------------------- | ------------- | ------------ | --------------------------- | ------------ | ----------------------------------------------------------- |
| 1             | 100                           | this machine          | 0.32          | 0.41–0.42    | 0.76–0.77                   | 37–69        | clean                                                       |
| 1             | 200                           | this machine          | 0.63–0.64     | 0.77–0.80    | 0.78–0.83                   | 44–57        | clean once; short freezes for a quarter of the viewers once |
| 1             | 225–275, two runs each        | this machine          | 0.71–0.87     | 0.64–0.81    | 0.95–1.10                   | 20–41        | clean, but for one freeze of all viewers in one run         |
| 1             | 300                           | this machine          | 0.94–0.95     | 0.80–0.88    | 1.08–1.17                   | 21–23        | clean once; one freeze of all viewers once                  |
| 1             | 300                           | this machine          | **0.09–0.31** | 0.88–0.91    | 0.10–0.34                   | 53–56        | **collapsed**                                               |
| 1             | 400                           | this machine          | **0.02–0.20** | 0.86–0.98    | 0.02–0.21                   | 49–70        | **collapsed**                                               |
| 4             | 50–200, and as many on LL-HLS | this machine          | 0.16–0.63     | 0.22–0.84    | 0.72–0.77                   | 26–37        | clean                                                       |
| 4             | 300                           | this machine          | 0.95          | 1.14–1.17    | 0.81–0.83                   | 26–32        | clean once; a fifth of the viewers froze once               |
| 4             | 400, four runs                | this machine          | 1.22–1.26     | 1.41–1.50    | 0.83–0.86                   | 27–59        | clean in two, all viewers froze for up to 1.2 s in two      |
| 4             | 500                           | this machine          | 1.58          | 1.68–1.88    | 0.84–0.94                   | 22–38        | clean                                                       |
| 4             | 600, one run                  | this machine          | 1.90          | 2.13         | 0.89                        | 30–34        | late, all viewers froze                                     |
| 4             | 800                           | this machine          | 2.03–2.25     | 1.29–1.79    | not comparable              | 54–65        | up to 1.9 s late                                            |
| 4             | 100                           | a second machine      | 0.32          | 0.48         | 0.66–0.67                   | 67–88        | clean                                                       |
| 4             | 200                           | a second machine      | 0.63–0.64     | 0.85–0.89    | 0.72–0.74                   | 70–90        | freezes for up to half the viewers                          |

A second run with 600 viewers is left out, because the whole machine stood still for some seconds
in the middle of it.

What that says:

- **A busy thread sends 0.66 to 1.17 Gbit/s of media, 0.75 to 1.33 on the wire.** It is lowest on
  a machine with much other work, where the relay shares its cores. Counting on 0.7 on the wire,
  as [the sizing study](../../docs/research/300k-sizing-2026-12.md) does, is right for a server
  whose threads are all in use.
- **It does not fall as viewers grow, until the thread is full. Then the relay collapses.** At 300
  viewers one worker served everyone on a quieter machine, and on a busier one sent a tenth to a
  third of what they needed, with its thread still busy. It did not recover during the run.
- **Four workers did not carry four times as much as one.** They served 500 viewers smoothly, 1.8 Gbit/s on
  the wire or 0.45 for each worker, and not 600, with half their threads idle. The machine was
  short of processor and also ran the viewers and the encoder, so this may be its limit and not
  the relay's. It was not found which. Measure one relay on an idle server before buying many.

## The scale tests

[docs/scale-tests.md](../../docs/scale-tests.md) has the tests at 30,000 and 300,000 viewers,
which take rented servers. Besides the fleet they use:

| Program                              | What it does                                                                                                                                                                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [scale.mjs](scale.mjs)               | Holds up a [relay tree](../../deploy/relay/README.md#relays-in-other-regions) with a stream, LL-HLS from an edge in each region and, with `--vendor`, a relay that plays another vendor's. Writes `targets.json` for the fleet and `pids/<region>` to kill one |
| [scale-region.sh](scale-region.sh)   | Runs one region of that tree on another server over SSH, until Ctrl-C                                                                                                                                                                                          |
| [region-drill.mjs](region-drill.mjs) | Kills a region under browser pages with the real player and a real session broker, and counts each page's rebuffers                                                                                                                                            |
| [ladders.mjs](ladders.mjs)           | Adds transcoding ladders until a rung loses frames. In software, unless `--encoder hardware` is given                                                                                                                                                          |
| [verdict.mjs](verdict.mjs)           | Holds a fleet report, and the chat test's, against the plan's targets, and prices a viewer's hour                                                                                                                                                              |

All on one machine, with a region that dies 15 s into the measured part:

```sh
node tools/load/scale.mjs --hls --vendor --workers 2      # ports 4860 to 4896, until Ctrl-C
node tools/load/fleet.mjs --viewers 200 --duration 40 --give-up 2 --targets .tools/scale/targets.json \
  --at '15=kill -9 $(cat .tools/scale/pids/eu)'
```

## The viewers

- **Headless MoQ** viewers are in [viewer/](viewer/src/main.rs), a small Rust
  client built from the moq-dev revision the relay is. Each has a WebTransport
  session and token of the kind a browser has, reads the catalog and follows the
  first video and audio renditions at the live edge, skipping a group that is more
  than 500 ms late. Up to 100 share a process. On the production server, at 3 Mbps, one costs
  about 4 MB of memory and 0.5% of a core, where a `moq` CLI process per viewer
  cost about 18 MB, 27 threads and 1.3%. With `--url` given more than once, a
  viewer goes to the next relay after 2 s without a picture, which the
  [relay tree's test](../../deploy/relay/README.md#relays-in-other-regions) uses.
- **Headless LL-HLS** viewers ([hls-viewers.mjs](hls-viewers.mjs)) follow the
  source rendition and the sound with blocking playlist reloads, and download
  every part; about 4 MB and 0.4% of a core each in the same run. `make load-fleet`
  has its own ([hls.rs](viewer/src/hls.rs)), which does the same for a third of that and
  speaks HTTP/2 to servers that do, one connection each.
- **Browsers** ([browsers.mjs](browsers.mjs)) are headless Chromium pages with
  the [player](../../web/player/README.md) on MoQ and hls.js in low-latency mode
  on LL-HLS.

Neither headless kind decodes anything. The [probe](../../deploy/monitoring/README.md#probes-and-alerts)
runs one of each around the clock.

## Fallback and QoE

By default the browsers measure each tier on its own: the MoQ player is given no
LL-HLS playlist, so it cannot fall back. With `--control URL`, the web server
passes `/api` to that controld, and each MoQ browser player gets its stream's
playlist and reports QoE to `/api/qoe`, as on the watch page. The report then
counts the players that fell back and why, and controld's Postgres holds their
events ([control](../../control/README.md#player-qoe)). A player that fell back
paints into a video element, which the burned-clock reader does not follow, so
its glass-to-glass figures stop at the fallback. Start the control plane on
ports of its own first, such as:

```sh
CONTROL_PORT=4810 CONTROL_INTERNAL_PORT=4811 CONTROL_DB_PORT=4812 CONTROL_DB_DIR= \
  WEB_PORT=4802 METRICS_ADDR=127.0.0.1:4813 make control
make load LOAD_ARGS="--control http://127.0.0.1:4810 --metrics"
```

With `--metrics`, [deploy/monitoring/local.sh](../../deploy/monitoring/local.sh)
can scrape the run and show its QoE per stream:
`QOE_DB=127.0.0.1:4812 local.sh relay=127.0.0.1:4806 packager=127.0.0.1:4807 control=127.0.0.1:4813`.

## The figures

Only the measured window counts, which starts 5 s after the last viewer did.

| Figure        | Headless                                                                                                                             | Browser                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Latency       | Drawn to received: each frame (MoQ) or the first frame of each part (LL-HLS)                                                         | Glass to glass: painted minus the burned clock, per new picture |
| Start-up      | Viewer start to first media                                                                                                          | Page opened to first picture                                    |
| Stall         | Media arrived after a player holding the buffer would have needed it, or stopped coming                                              | The picture stood still for over 500 ms                         |
| Time stalled  | From the missed playout time until the buffer is full again, as a share of time watched                                              | Time the picture stood still                                    |
| Freeze        | The picture stood still for over 200 ms, by a stall or because the viewer was away and missed what came next. `make load-fleet` only | The same as a stall                                             |
| Media skipped | Holes of over 100 ms in capture time: what the viewer never got                                                                      | Not measured; it shows as a stall                               |
| Errors        | Failed sessions, subscriptions and requests                                                                                          | Player and hls.js errors, fatal or not                          |

Headless viewers know a picture's age only from the catalog clock (MoQ) or the
playlist dates taken from it (LL-HLS). Through `moq import ts`, which the test
publishes with, that clock runs ahead of the picture by a different amount each
session: 39 to 191 ms in runs on the production server on 2026-12-05 (SRT ingest no longer does,
since [#100](https://github.com/subculture-collective/zaal/issues/100)).
[clock.mjs](clock.mjs) decodes each stream's barcode before and after the run,
and the headless latencies have the first reading taken off. The report lists
both readings.

## Limits

- Viewers, publishers, relay and packager run on one host over loopback. Nothing
  here measures a network, and a busy generator makes the figures worse: read
  them with the load average the report gives. [Several machines](#several-machines)
  takes the viewers off it.
- Publishers bypass the ingest gateway, and nothing is transcoded: every viewer
  watches the source rendition.
- LL-HLS viewers speak HTTP/1.1 to the packager, with no CDN, and use no token,
  as the packager asks for none yet.
- A headless viewer's stalls are a model of a player with a fixed buffer. It does
  not change its speed or rendition as real players do.

## Through the LL-HLS edge

[edge-count.mjs](edge-count.mjs) runs the headless LL-HLS viewers against one
stream through the [edge](../../deploy/hlsedge/README.md) and reads the edge's
counters before and after, so it shows how many requests reach the origin for a
given audience:

```sh
node tools/load/edge-count.mjs --url "http://127.0.0.1:4474/$token/live.hang/index.m3u8" \
  --metrics http://127.0.0.1:9108/metrics --viewers 200
```

## Test

`make check` runs `make check-load`: Node tests of the figures, the playlist
reader, the split of viewers and the coordinator, which is killed and interrupted
there, and `cargo clippy` and tests for the viewer and the worker.
The viewer's moq-dev revision must match
[scripts/install-moq.sh](../../scripts/install-moq.sh); a test checks that.
