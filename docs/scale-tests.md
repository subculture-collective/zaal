# The scale tests

How to run the four tests that decide whether Zaal can hold a very large audience, what each needs, and what a small rehearsal of them showed on 2026-12-23. **None has been run at its real size.** That takes rented servers and written permission from their owner.

| Test | Question | Issue |
|---|---|---|
| [Viewers and streams](#viewers-and-streams-81) | Do 30,000 viewers of one stream, and 200 streams at once, stay within the targets? | [#81](https://github.com/subculture-collective/zaal/issues/81) |
| [Losing a region](#losing-a-region-83) | Do viewers carry on when a region, or a second vendor, dies under that load? | [#83](https://github.com/subculture-collective/zaal/issues/83) |
| [Chat](#chat-92) | Does chat reach 300,000 connections in one channel within half a second? | [#92](https://github.com/subculture-collective/zaal/issues/92) |
| [Everything at once](#everything-at-once-93) | Does all of it hold together at 300,000, and what does a viewer cost? | [#93](https://github.com/subculture-collective/zaal/issues/93) |

Every command here was run in the rehearsal, with smaller numbers, unless it says **not yet tried**. Numbers without a source are from [the rehearsal](#the-rehearsal).

## Before any of them

### Fix first

Nothing stops #81 or #83. For the others:

- **Chat, #92 and #93**: deploy a build with [PR #872](https://github.com/subculture-collective/zaal/pull/872) first. Without it every signed-in viewer asks for a pending warning every 5 seconds, 60,000 questions a second at 300,000, and the test with guests does not show it.
- **Chat for a real audience**: raise the web front's limits, below. The test goes to the gateways directly, so it can pass while the site cannot carry the same viewers.
- **After #81**: set each relay's [`capacity`](../control/README.md#a-full-relay) to at most two thirds of what the test proved. Past its limit a relay does not serve everyone a little worse; it stops serving nearly everyone.

### Get permission in writing

This traffic looks like an attack, and a provider that was not told will cut it off. Ask for a written yes that names the date, the hours, the addresses and the peak:

| Whom | What to tell them |
|---|---|
| The provider of the rented servers | Up to 110 Gbps of UDP and TCP between your own servers for two hours, 30,000 connections; for chat 18 Gbps and 300,000 connections to one server. Ask too whether the free traffic is counted by the hour for hourly servers |
| The CDN, for #93 | The same, with requests a second. Bunny [wants notice](https://bunny.net/acceptable-use/) of live events above 10,000 viewers |
| A second relay vendor, if a real one is used for #83 | Load tests against it. Without a yes, use the stand-in below |

### Keep away from production

**No load test and no kill drill runs on the machine that serves production**, not even a small one while nobody is live. The rehearsal below was on that machine. It froze that day, during another job that restarted a transcoder every 25 seconds on the video encoder production uses, and had to be restarted. Whether that, the load or neither was the cause is not known, and this rule is a precaution. Setting `TRANSCODE_ENCODER=software` is not enough to keep off that hardware, because `moq transcode` also decodes on it.

Nor do the tests touch production's keys, database or uplink: the stack below makes test keys of its own.

### Rent

Prices and stock were read on 2026-12-23 from [Latitude.sh](https://www.latitude.sh/pricing), which rents by the hour: US prices, before tax. Inbound traffic is free, and each server brings 20 TB outbound a month, pooled within a country, then $0.01 a GB.

| For | Server | An hour | In stock |
|---|---|---|---|
| Relays, the coordinator and the chat server | rs4.metal.large: 32 cores, 64 threads, 2 × 100 Gbps | $6.44 | 15 in Dallas, 3 elsewhere in the US, 4 in London, 3 in Amsterdam |
| Load machines | m4.metal.small: 6 cores, 12 threads, 2 × 10 Gbps | $0.81 | 19 in the US, 29 in London, 15 in Amsterdam |

| Test | Relays or chat server | Load machines | Four hours | Traffic out in two hours |
|---|---|---|---|---|
| #81 | 6 × rs4: 5 regions and the coordinator, $155 | 25, $81 | **about $240** | 96 TB, within the free 120 TB |
| #83 | the same six | the same 25 | nothing more in the same four hours; $59 for a fifth | included |
| #92 | 1 × rs4, $26 | 6, $19 | **about $45** | 17 TB, included |
| #93, small stream | 3 × rs4, $77, and #92's | 40, $130, and #92's | **about $580**, with 65 TB from a CDN at $5 a TB | 65 TB of CDN |
| #93, full stream | as many relays as its MoQ share needs | 175, $567 | about $4,700 and the relays | 899 TB of CDN |

The machine counts come from [the sizing study](research/300k-sizing-2026-12.md), section 7. Six relay servers, because the 22,500 MoQ viewers of #81 take 80 Gbps and the 7,500 on LL-HLS 27, and a server with 64 threads should carry about 36: 64 threads × 0.7 Gbps × 0.8 for its slower clock. That puts each at about half its limit, and at two thirds when #83 has taken one away. The 0.7 was [measured again](#one-relay) here and stands. That 64 threads carry 64 times as much as one is an assumption: four workers here carried only 0.45 Gbps each before the picture suffered. At that rate a server carries 23 Gbps, which is still enough for #81 but leaves nothing for #83. So find one relay's limit first, as described under #81.

Renting relays by the hour means #81 and #83 do not have to wait for the six servers of the 30,000 base, at about $11,300 a month. The test then shows what the software does at that size. What those particular servers carry is a separate question for one of them.

Spread the load machines over at least two sites, and put the relays of different "regions" at different sites if stock allows. Otherwise the run says nothing about distance.

### Set up

**The coordinator** is one rented server with fresh Debian 13. It runs the home relay, the publisher, the packager and the programs that lead the test. Build once in a clean checkout, then copy it with its tools, so that nothing has to be compiled there:

```sh
make e2e-tree                                               # builds moq and moq-relay, and checks the tree
make load LOAD_ARGS="--viewers 10 --duration 5 --streams 1" # builds the viewer and the packager
scripts/install-chat.sh
(cd services/forward && cargo build --release --locked)     # only for scale.mjs --vendor
cp "$(node -p process.execPath)" .tools/bin/node

to=root@<coordinator>
rsync -a --exclude .git --exclude target --exclude .tools ./ $to:zaal/
rsync -aR .tools/bin {tools/load/viewer,services,services/forward}/target/release/switch-tv-{load-viewer,packager,forward} $to:zaal/
```

The last line complains about the six combinations that do not exist; the three programs that do are copied. Then, on the coordinator:

```sh
apt-get install -y ca-certificates curl ffmpeg golang iproute2 procps openssh-client make rsync
cd zaal; export PATH=$PWD/.tools/bin:$PATH; ulimit -n "$(ulimit -Hn)"
```

Give it an SSH key of its own, put that key on the other servers, and log in to each once to accept its host key. Take the key off again afterwards.

**Relays, chat server and load machines** need no installation. On each:

```sh
ulimit -Hn                                       # 524288 on Debian 13. Must exceed three times its viewers
sysctl -w net.core.rmem_max=8388608 net.core.wmem_max=8388608       # relays: room for bursts of UDP
sysctl -w net.ipv4.ip_local_port_range="1024 65535"                 # load machines: 64,000 ports instead of 28,000
```

The two `sysctl` lines are **not yet tried** on a rented server. The test server had the first already, and the rehearsal stayed below the ports of one address.

Then run the test at a hundredth of its size, look at the report, and only then at a tenth and in full. A mistake found with 300 viewers costs nothing.

### Stop when

- a provider writes or calls. Ctrl-C in `fleet.mjs` ends all its viewers within a second and still gives a report;
- a load machine has more than three quarters of its cores busy, or drops UDP datagrams (the report's second table). What it measures from then on is itself;
- a relay sends less than it did a minute ago while its processor stays busy. It will not recover by itself: see [the relay](#one-relay). More viewers only make it worse;
- the rent reaches twice the estimate.

## Viewers and streams (#81)

### 30,000 viewers of one stream

First find what one of the rented relays carries, since the plan rests on it. Start the stack below with one region, send that region 2,000 viewers, then 4,000, and look at the cost with `relay-cost.sh` until the picture suffers. If a server stops far below 36 Gbps, rent more of them or test with fewer viewers.

Write the tree. Each rented relay server but one is a region of its own, with an origin and one edge. The sixth is the coordinator, with the home relay and the "vendor", so for #81 and #83 it is an rs4.metal.large too. `tree.json`:

```json
{
  "home": "https://192.0.2.1:4860",
  "regions": [
    {
      "id": "one",
      "origin": { "id": "one-origin", "host": "192.0.2.11:4861" },
      "edges": [{ "id": "one-1", "host": "192.0.2.11:4862" }]
    }
  ]
}
```

with `two` to `five` after it. Use addresses, not names, since the test certificates are for addresses. Then, on the coordinator, each in a terminal of its own:

```sh
# Home, the stream (720p30 at 3 Mbit/s) and LL-HLS. Prints "up until Ctrl-C" when it plays.
node tools/load/scale.mjs --host 192.0.2.1 --tree tree.json --part home --hls --vendor \
  --edge http://192.0.2.11:8480 --edge http://192.0.2.12:8480   # and so on, one for each region

# Each region, on its server. 0 workers would be one for each thread; name the number instead.
tools/load/scale-region.sh root@192.0.2.11 one tree.json .tools/scale 64 192.0.2.11:8480
```

A look at one relay's cost, on that relay's server, during the measured part; `relay-cost.sh` is already there:

```sh
cd /tmp/zaal-scale-one && tools/load/relay-cost.sh 4862 http://127.0.0.1:4872/metrics 60 samples.tsv
```

And the viewers, three quarters of them on MoQ:

```sh
make load-fleet FLEET_ARGS="--targets .tools/scale/targets.json --hls-share 0.25 \
  --host root@192.0.2.101 --host root@192.0.2.102 \
  --viewers 30000 --ramp 120 --settle 30 --duration 300 --give-up 2 --retry 0.5 --out runs/81"
node tools/load/verdict.mjs --run runs/81
```

On the coordinator, which has no Rust, replace `make load-fleet FLEET_ARGS="…"` with `node tools/load/fleet.mjs …`.

**Pass**: `verdict.mjs` exits with 0. It wants the 95th percentile of latency under 1 s on MoQ and 4 s on LL-HLS, as the issue asks, start-up within the plan's targets, and a picture for every viewer. Also read the rows for each server: one overfull relay can hide in a total.

**If it fails**, run again with half the viewers. A relay at its limit fails at once, not gradually, so halving finds the number it carries in two or three runs.

### 200 streams

Two separate limits:

- **Transcoding.** On a machine with the kind of video encoder that is to be used, and not the production server:

  ```sh
  node tools/load/ladders.mjs --max 30 --encoder hardware
  ```

  It adds one full ladder at a time until a rung loses frames. The production server's encoder was tried up to five ladders of a 1080p30 stream, with other work on the machine: four lost nothing, and the fifth lost 4% of one rung while the encoder was busy only 53% of the time. So about 10% of that encoder for each ladder, and something other than the encoder failed first. 200 streams need as many such machines as it takes; the sizing study says 10 to 20 GPUs.

- **Relays.** `scale.mjs --small 200` adds 200 untranscoded 360p streams to the tree. Then point a fleet at those, with two viewers each:

  ```sh
  node tools/load/fleet.mjs --targets .tools/scale/targets.json --hls-share 0 --viewers 400 --out runs/81-streams
  ```

**Pass**: `ladders.mjs` reaches the number of ladders each transcoding machine is to carry, and no stream of the second run is without a picture. Two hundred full ladders are about 2.8 Gbps for each region, so the home relay needs a data centre: production's 1 Gbps uplink is too small.

## Losing a region (#83)

The same stack and fleet as for 30,000 viewers, with two commands that run by themselves during the measured part: a whole region is killed without warning after 60 s, and the "vendor" after 180.

```sh
node tools/load/fleet.mjs --targets .tools/scale/targets.json --hls-share 0.25 \
  --host root@192.0.2.101 --host root@192.0.2.102 \
  --viewers 30000 --ramp 120 --settle 30 --duration 300 --give-up 2 --retry 0.5 --out runs/83 \
  --at "60=ssh root@192.0.2.11 'kill -9 -- -\$(cat /tmp/zaal-scale-one/pgid)'" \
  --at "180=kill -9 \$(cat .tools/scale/pids/vendor)"
```

Leave room: with one of five regions gone, the other relays get a fifth more viewers within seconds, each of whom opens a new connection. Run #81 first and take at most two thirds of what it proved.

The "vendor" is a relay of ours that gets the stream as another vendor's would, over MoQ transport draft 18 ([forwarder](../services/forward)). A real vendor cannot be asked to fail. To imitate it with one, block its addresses on the load machines instead (**not yet tried**).

`fleet.mjs` has viewers in thousands, but they only imitate the player: they leave a relay after 2 s without a picture and take the next. For what people see, run browsers with the real player, and a real session broker, beside it:

```sh
node tools/load/region-drill.mjs --stack .tools/scale --kill eu --pages 8
```

This needs what `make e2e` needs, Chromium and PostgreSQL among them, and a stack on one machine (`scale.mjs --hls` without `--tree`). On a bare Debian server it is **not yet tried**.

**Pass**, by the issue's two criteria:

- *Viewers resume within the player's retry time*: in the report's rows for the servers that were killed, "Longest freeze" is no more than the wait before leaving (2 s) plus the time to join again, and "Failed" is 0.
- *No more than one rebuffer each*: "Froze once / more often" has 0 after the slash, and `region-drill.mjs` exits with 0.

## Chat (#92)

```sh
CHAT_LOAD=1 CHAT_LOAD_LISTEN=192.0.2.50 CHAT_LOAD_CONNECTIONS=300000 CHAT_LOAD_GATEWAYS=12 \
CHAT_LOAD_JOIN_RATE=4000 CHAT_LOAD_SECONDS=300 CHAT_LOAD_OUT=/root/chat.json \
CHAT_LOAD_HOSTS="root@192.0.2.101=50000 root@192.0.2.102=50000 …" \
  go test -count=1 -timeout 30m -run '^TestLoad$' -v ./chat     # in control/, on the chat server
```

Run it on the chat server itself, set up like the coordinator. It starts NATS, the chat service and the gateways there, and `chatcrowd` on the load machines. The plan for 300,000:

- **12 gateways of 25,000 connections.** A gateway opens one file for each connection and `deploy/tv` allows it 65,536, so 25,000 leaves room for a second gateway's viewers when one dies. Twelve on one machine were tried with 1,200 connections in all.
- **One server with 64 threads for all of them.** 10,000 connections took 1.0 to 1.2 threads and 335 to 365 MB of the test machine, so 300,000 take 30 to 36 of its threads, about 45 slower ones, and 11 GB. It sends 16 to 18 Gbps.
- **6 load machines of 50,000.** That is about 4,200 ports to each gateway, so the default range of 28,000 is enough.
- **75 seconds to join**, at 4,000 a second.

Raise the connections in steps, 50,000 on one load machine first: the only second machine tried so far held 4,000 and not 8,000.

**Pass**: the test succeeds, which needs the 99th percentile under 500 ms, stricter than the issue's 95th, every message accounted for by every connection, and none lost. `chat.json` has the 95th. For the cost of 100,000 connections, take the gateways' processor time and memory from the log and the price of the server.

### Through the web front

In production chat does not go to a gateway directly: it passes Caddy at the edge and the web front, which also serves the site. That path has limits of its own:

| Limit | Default | Holds | Raise |
|---|---|---|---|
| Chat connections the web front accepts | 20,000 in all | 20,000 | `CHAT_CONNECTIONS` in `site.env`, after [the ports](../deploy/tv/README.md#how-many-can-chat) |
| Files of each gateway | the same in `switch-tv-chat-gateway@.service` | 65,000 | not needed at 25,000 a gateway |
| Ports from the edge to the front, and from the front to one gateway | 28,232 (`net.ipv4.ip_local_port_range`) | 28,000; the front has as many again for each further gateway | `1024 65535`: 64,000. Or more addresses for the front |

Before the front had that limit, the rehearsal showed what a full chat does. With 2,000 files allowed, 987 of 1,500 connections joined, and **a new visitor of the site got no answer at all**. Now the viewers past the limit are refused and the site stays up ([#879](https://github.com/subculture-collective/zaal/issues/879)).

The numbers in the table are worked out, not measured. Two attempts on one machine ended at 21,894 and 23,759 connections, because the test's own viewers and the front were taking ports from the same range. The tool no longer does that, but the run was not repeated. This command has been tried with 500 connections, and at 40,000 is **not yet tried**:

```sh
CHAT_LOAD=1 CADDY_BIN=$PWD/../.tools/bin/caddy CHAT_LOAD_FRONT=1048576 CHAT_LOAD_CONNECTIONS=40000 \
  go test -count=1 -run '^TestLoad$' -v ./chat     # in control/. The front as deploy/tv installs it
```

## Everything at once (#93)

The stack of #81, #92 beside it at the same time, and one verdict over both:

```sh
# The small stream, 360p15: it proves connections, requests and start-up at a tenth of the bandwidth.
node tools/load/scale.mjs --host 192.0.2.1 --tree tree.json --part home --hls --edge https://<the CDN's host> \
  --size 640x360 --fps 15 --bitrate 100k --audio-rate 16000 --audio-bitrate 24k
( … the chat test above, with CHAT_LOAD_SECONDS=600 … ) &
node tools/load/fleet.mjs … --viewers 300000 --hls-share 0.925 --ramp 300 --duration 300 --out runs/93
node tools/load/verdict.mjs --run runs/93 --chat chat.json
```

LL-HLS for 277,500 viewers has to come from a CDN in front of the coordinator's edge. Name it to `scale.mjs` as `--edge https://<the CDN's host>`, with `http://<coordinator>:4893` as its origin. That is **not yet tried**, with any CDN: do it first with 100 viewers and check at the origin that identical requests are merged ([edge](../deploy/hlsedge/README.md)).

**Pass**: `verdict.mjs` exits with 0. It holds the run against [the plan's targets](architecture-plan.md#targets) and prints the cost of a viewer's hour from the bytes the viewers received; give it the prices that were really paid with `--relay-tb` and `--cdn-tb`. Whether 300,000 viewers of a small stream satisfy the issue, or it takes 3 Mbit/s (about 175 load machines and $4,700), is the owner's decision.

## Clean up

1. Ctrl-C in `scale-region.sh` and `scale.mjs`. Each removes what it started; `scale-region.sh` also its directory on the relay's server.
2. On every rented server: `ls /tmp | grep zaal; pgrep -a 'moq|hlsedge|centrifugo|chatcrowd'` shows nothing.
3. Copy `runs/` and `chat.json` home. Not `.tools/scale`: it holds the run's signing key.
4. Delete the rented servers in the provider's console, and look at the bill the next day. Hourly rent goes on until they are deleted, not until they are idle.
5. Remove the CDN's test zone and the coordinator's SSH key.

## Results

Nothing yet. One row for each run at size:

| Date | Test | Viewers or connections | Servers | Latency p95, MoQ / LL-HLS | Start-up p95 | Chat p95 | Froze once / more often | Passed | Report |
|---|---|---|---|---|---|---|---|---|---|
| | | | | | | | | | |

## The rehearsal

2026-12-23, on one machine with 24 threads that others were using, and a second one with 4 old cores behind a 1 Gbit/s link. Everything was on test keys and ports of its own. Load averages are of the first machine. **Nothing here proves an acceptance criterion**: it shows that the tools work and where the limits begin.

### Viewers

A home relay, two regions of three relays, a vendor's stand-in and LL-HLS through our own edge with signed URLs. One 720p30 stream at 3 Mbit/s, 1,000 viewers, 200 of them on the second machine, load average 47–72:

| | Viewers | Latency p95 | Target | Start-up p95 | Target | Viewers who stalled |
|---|---|---|---|---|---|---|
| MoQ | 500 | 447 ms | 1 s | 394 ms | 1.5 s | 471 |
| LL-HLS | 500 | 918 ms | 4 s | 215 ms | 3 s | 202 |

The targets were met, but the picture was not smooth: 21 of the machine's 24 threads were busy, with the encoder of the stream among them. With 400 viewers and chat beside them, below, nobody on MoQ stalled.

The vendor's stand-in delivered later than our own relays, 612 ms against 235 at the 95th percentile.

### One relay

A busy thread carried 0.75 to 1.33 Gbps on the wire, so the sizing study's 0.7 stands as a cautious figure. A relay whose thread is full does not slow down, it collapses. Four workers did not carry four times one. The table and the method are in [the load tools' README](../tools/load/README.md#what-a-relay-carries).

An LL-HLS edge used 0.09 of a thread for 100 viewers at 3 Mbit/s, so about 3.6 Gbps for each busy thread. That is without TLS, from one run.

### Many streams

Untranscoded 360p streams at 600 kbit/s through the tree, each watched by two viewers:

| Streams | Viewers | Latency p95 | Without a picture | Froze | Home relay | Load average |
|---|---|---|---|---|---|---|
| 50 | 100 | 41 ms | 0 | 0 | 0.21 threads, 260 MB | 22 |
| 200 | 400 | 222 ms | 0 | 8, once each | 0.83 threads, 948 MB | 60–68 |

A bit costs the relay about four times as much here as in one large stream, because there is work for each stream and each picture.

Full ladders on the production server's encoder: see [200 streams](#200-streams).

### Losing a region

| Run | Viewers lost with the region | Pictures stopped | Longest | Load average |
|---|---|---|---|---|
| Region on the second machine, killed over SSH; 30 viewers | 10 on MoQ, 5 on LL-HLS | once each | 2,982 ms, 333 ms | 31 |
| Browsers with the real player and a real broker, twice 10 pages | 20 | 1 rebuffer each | 0.8 to 4.3 s, half under 2.5 s | 32–55 |
| 1,000 viewers, all on one machine's relays; region, then vendor | 200 on MoQ and 250 on LL-HLS; then 100 | cannot be told | 3.8 s; then 5.6 s | 55–77 |

- In the last run everyone was found a new relay, but the machine was so full that viewers of untouched relays froze repeatedly too. So it says nothing about "once each". The 5.6 s after the vendor's death are two waits: the next relay those viewers tried was the dead region's.
- The browsers went to LL-HLS first, because the broker still offered the dead region's other relay; it takes up to 18 s to notice. Now it [checks the region as soon as a viewer reports a loss](../control/README.md#several-relays) (#880). These runs were before the player could move between CDNs and before relays had a capacity.
- They went back to MoQ about ten seconds later. The drill reported a second still picture then, of 0.5 to 1 s. That was its own mistake: it looked at MoQ's picture while that was still hidden behind LL-HLS. The picture people see stood still for 150 ms at most in 30 runs ([player](../web/player/README.md), #881).

The drill with browsers was repeated for #880 on GitHub's runners (4 cores, load average up to 3.2), five times with four pages, at 360p:

| Broker | Went to | Rebuffers each | Picture still |
|---|---|---|---|
| Before #880 | LL-HLS, 20 of 20 | 1 | 1.4 to 4.1 s, half under 3.1 s |
| With #880 | a relay outside the region, 20 of 20 | 1 | 1.2 to 3.7 s, half under 2.8 s |

Up to 3 s of that is the player's random wait, which keeps a dead relay's viewers from all asking at once.

### Chat

| Run | Connections | Delivery p95 / p99 | Lost | Load average |
|---|---|---|---|---|
| Through the web front, 2 gateways | 500 | 149 / 152 ms | 0 | 33 |
| 12 gateways on one machine | 1,200 | 214 / 309 ms | 0 | 75 |
| Beside 400 viewers, 2 gateways, 90 s | 5,000 | 157 / 169 ms | 0 | 33 |

50,000 connections on one machine were [measured earlier](../deploy/chat/README.md), and not repeated.

### Everything at once

200 viewers on MoQ, 200 on LL-HLS and 5,000 chat connections at 50 messages a second, for a minute, 100 of the viewers on the second machine, load average 33. What `verdict.mjs` printed:

| | Target | Measured | Met |
| --- | --- | --- | --- |
| MoQ latency, p95 | < 1000 ms | 71 ms | yes |
| MoQ start-up, p95 | < 1500 ms | 30 ms | yes |
| MoQ viewers with a picture | all 200 | 200 | yes |
| LL-HLS latency, p95 | < 4000 ms | 652 ms | yes |
| LL-HLS start-up, p95 | < 3000 ms | 18 ms | yes |
| LL-HLS viewers with a picture | all 200 | 200 | yes |
| Chat delivery, p95 | < 500 ms | 157 ms | yes |
| Chat connections with every message | all 5000 | 5000, 0 lost | yes |

A viewer's hour cost $0.00627 at the study's prices of $2.74 a TB from relays and $5 from a CDN, with half the viewers on each.

### On a bare Debian 13

In a container with nothing but the packages above and the copied checkout, the stack, a fleet of 20 viewers, the verdict and a chat test of 500 connections ran.

### Cut short

The machine froze at 10:35 UTC, and these had not started:

- The front at 40,000 connections, and at 36,000 with the installed file limit.
- One relay with four workers against four relays with one, which would say whether the limit above is the relay's.
- One worker with 350 and 400 viewers on a quieter machine.

### Not tried

- Anything on rented servers, over a real distance, or with a CDN.
- The small stream of #93 with more than six viewers.
