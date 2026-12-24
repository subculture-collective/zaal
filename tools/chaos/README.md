# Chaos suite

Takes away one part of the platform at a time while people watch or chat, and reports what
they noticed against a threshold. It exits with status 1 when a threshold is exceeded.

```sh
make chaos                                      # every failure, about 10 minutes
make chaos RUN=relay                            # one of them
make chaos RUN="cdn chat" CHAOS_ARGS="--viewers 1000 --players 5"
```

Each failure gets a stack of its own on loopback, started for it and stopped after it. It
touches nothing else, so it says nothing about the production servers.

| `RUN`                 | What fails                                                                           |
| --------------------- | ------------------------------------------------------------------------------------ |
| `relay`               | The edge relay that everybody is on is killed                                        |
| `relay-frozen`        | It stops running but keeps its connections (`SIGSTOP`)                               |
| `relay-overloaded`    | It gets 12% of the processor time it was using ([below](#a-relay-that-is-only-slow)) |
| `cdn`                 | A CDN refuses connections                                                            |
| `cdn-frozen`          | A CDN accepts requests and never answers                                             |
| `chat`                | One of three chat gateways is killed while 50 messages a second arrive               |
| `transcoder`          | The transcoder is killed, with a standby waiting                                     |
| `transcoder-vanished` | Every packet of its machine is dropped, with a standby waiting                       |
| `transcoder-ll-hls`   | The transcoder is killed while people watch LL-HLS, with a standby waiting           |

| `CHAOS_ARGS`    | Default | Meaning                                                                |
| --------------- | ------- | ---------------------------------------------------------------------- |
| `--viewers`     | 200     | Synthetic MoQ viewers, for relays and transcoders                      |
| `--players`     | 3       | Real players in Chromium, for relays and CDNs                          |
| `--connections` | 3000    | Chat connections                                                       |
| `--seconds`     | 20      | Watched after a relay or transcoder failed                             |
| `--port`        | 4900    | First of 27 ports; the chat test picks its own                         |
| `--slow`        | off     | Makes recovery too slow, to see the suite fail ([below](#can-it-fail)) |
| `--out`         |         | Report directory instead of `.tools/chaos/<start time>/`               |

A transcoder is watched by one player on each rendition, whatever `--players` says. A
failing CDN is met by ten new viewers a second, which are requests and not players.
`relay-overloaded` needs a systemd user session.

Transcoders always encode and decode in software (OpenH264), so the suite never opens a GPU
that something else on the machine is using.

## The figures

- **Recovery**, for a picture: from the failure to the end of the last wait of more than half
  a second for a new picture. It is 0 for a viewer who had no such wait, and "never" for one
  whose picture stood still at the end. For `relay-overloaded` it is from the start of the
  first such wait, because the picture goes on until the relay has fallen behind. For chat:
  from losing the connection to being subscribed again.
- **Longest still picture**: the longest wait for a new one after the failure. A player goes
  on with what it has buffered, so this can be shorter than recovery.
- **Messages lost**: chat messages the chat did not take. The suite also fails when viewers on
  the other gateways did not all receive the same ones. Neither counts what a returning
  viewer misses: history gives them the last 50 messages, and when more were sent meanwhile
  the web chat shows a mark there. The report says how many that was.
- **Load average**: at the failure. A busy machine slows everything here, so read the other
  figures with it.

## Thresholds, and why

They are what the design allows, added up from its own waits. None was chosen from a run, so
do not raise one because a machine is busy: the load average is there to explain that. The 2 s
to get back into the chat is an allowance; nothing else sets a limit for it.

| Failure                 | Viewers               | Threshold    | Why                                                                                                                                                                                                                                                             |
| ----------------------- | --------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `relay`, `relay-frozen` | Players               | All in 6.5 s | 0.5 s until a picture counts as stalled, 1.5 s for the relay to answer, up to 3 s so that not everybody asks for a relay at once, and the plan's 1.5 s to start on MoQ. None may leave for LL-HLS                                                               |
| `relay`, `relay-frozen` | Synthetic             | 95% in 3.5 s | They leave after 2 s without a picture and have 1.5 s to start                                                                                                                                                                                                  |
| `relay-overloaded`      | Players               | All in 5 s   | #884. From the second stall it is up to 1 s so that not everybody asks for a relay at once, and 1.5 s for the next one to have the broadcast; how soon the second follows the first depends on the relay. None may leave for LL-HLS, and at least one must move |
| `cdn`                   | Players               | All in 6 s   | hls.js asks again after 1 s, up to 2 s so that not everybody asks for a CDN at once, and the plan's 3 s to start on LL-HLS. The picture may stand still 2.5 s less, which is what they hold                                                                     |
| `cdn-frozen`            | Players               | All in 8 s   | The same, with 3 s of silence before a CDN counts as lost                                                                                                                                                                                                       |
| `cdn*`                  | New viewers           | 60 s         | #80: how long controld may go on sending them to a CDN that fails                                                                                                                                                                                               |
| `chat`                  | On the killed gateway | 95% in 6 s   | The client waits 2 to 4 s so that not everybody comes back at once, then has 2 s to connect, subscribe and read the history. No message may be lost                                                                                                             |
| `transcoder*`           | On MoQ                | All in 2 s   | #87: one stall of less than 2 s on every rendition, without leaving it or MoQ                                                                                                                                                                                   |
| `transcoder*`           | On LL-HLS             | All in 4.5 s | #87: the same stall, which begins once the player has played the 2.5 s it holds. The picture may stand still for 2 s                                                                                                                                            |

The plan's start times are in [section 1](../../docs/architecture-plan.md#1-goal).

## A relay that is only slow

The player leaves a relay that is gone: one that does not answer a second connection within
1.5 s. A slow one answers, so there the player goes by its stalls: at the second within 30 s it
[tries another relay](../../web/player/README.md#when-a-relay-is-slow) once.

`relay-overloaded` gives the relay 12% of the processor time it was using. It gets by with less
than it used, because it then sends more at a time: with a quarter hardly a picture stopped in two
of four runs. On GitHub's runners on 2026-12-23, with 100 viewers and 3 players a run, all 21
players of seven runs moved, asked for no LL-HLS and were steady 1.3 to 4.9 s after their first
stall. The longer times are those of players whose second stall came late.

So a relay that gets slower little by little can take longer to leave. In three runs that went from
25 to 7% over 12 s it was 1.5 to 6.2 s from the first stall to a steady picture, over the 5 s limit
for one of nine players, again without LL-HLS.

The synthetic viewers stay on the slow relay here, and the report has no row for them. They
have no rule for stalls, and those who left would relieve the relay, so that players who stayed
would get their picture back too. How many viewers may leave in a second is controld's part, which
its own tests check. What the players' second connections cost a slow relay with a crowd of real
players on it has not been measured.

## Can it fail

`--slow` makes recovery too slow in each failure, without touching a threshold, so each has to
be reported as FAIL:

- `relay*`: the next relay is named after 6 s, and synthetic viewers try the lost one twice.
- `cdn*`: controld's answer about another CDN takes 10 s. New viewers are not affected.
- `chat`: clients wait 8 to 16 s before they come back.
- `transcoder*`: there is no standby, and a killed transcoder is not restarted.

[impact.test.mjs](impact.test.mjs) checks the arithmetic, in `make check-load`.

## What it uses

It adds no stacks of its own. The relays are [local-tree.mjs](../../deploy/relay/local-tree.mjs)'s,
the CDNs [steering.mjs](../../deploy/hlsedge/steering.mjs)'s, the transcoders
[failover.mjs](../../services/transcode/failover.mjs)'s, the chat is
[TestLoad](../../control/chat/load_test.go), and the viewers are the [load test](../load/README.md)'s.

It does not run for pull requests, because a shared runner's other work shows in the figures.
The `chaos` workflow runs it by hand.
