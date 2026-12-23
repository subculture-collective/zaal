# Forwarder

Publishes live public streams to another vendor's MoQ relay as well as our own, so that
controld can send viewers there ([Several relays](../../control/README.md#several-relays)).
It is off: nothing here runs until `DELIVERY_CONFIG` lists a relay whose `vendor` is not
`own` and someone starts `forwardd`. Cloudflare is the vendor planned, and it is on hold
([when to turn it on](#cloudflare)).

```
our relay ── moq-lite ── switch-tv-forward ── moq-transport-18 ── the vendor's relay
                              │ one process per broadcast and vendor relay
controld ── which streams are public ── forwardd ── what is on offer ── controld
```

Two programs:

- `forwardd` ([control/cmd/forwardd](../../control/cmd/forwardd/main.go), in Go beside
  controld) asks controld about every half second which live streams are public, and keeps one
  `switch-tv-forward` running for each of them and each vendor relay.
- `switch-tv-forward` (this crate) copies one broadcast. It reads the broadcast and everything
  beneath its name from our relay, which covers the catalog, the audio and the transcoder's
  rungs, and offers it to the vendor under the same names without decoding it.

It is a program of its own because the pinned moq-dev has none that fits: the `moq` command
line cannot copy from one relay to another, and moq-relay's clustering works in both directions
and shares every broadcast.

## What it promises

- **Public streams only.** controld lists a stream when it is live, belongs to a streamer's
  channel and `delivery.Privacy` allows it, the same rule viewers are sent by. A stream that
  stops being public is withdrawn. Without an answer nothing new starts, and after 5 seconds
  without one everything is withdrawn.
- **Our own path is untouched.** The forwarder is one more viewer of our relay. It never
  publishes there, and what the vendor announces is not read.
- **No moq-lite to a vendor.** It offers moq-transport draft 18 and nothing else.
- **It comes back.** When a session, the vendor's relay or the process ends, `forwardd` starts
  a new process after 1 second, doubling to at most 15, with jitter. A process that published
  for 10 seconds starts the count again. A relay that dies without closing its sessions is
  noticed when QUIC times out, about 13 seconds later.
- **The publish token stays here.** It goes from its file to the process's environment, and
  is taken out of any error before it is logged.

"On offer" means that the vendor's session is up, our relay has the broadcast and it has been
handed to that session. moq-dev does not say whether the vendor accepted the name, so a vendor
that refuses it without closing the session is not noticed.

## Run

| Variable | Default | |
|---|---|---|
| `DELIVERY_CONFIG` | unset: `forwardd` says there is nothing to do and ends | The file controld uses |
| `CONTROL_INTERNAL_URL` | `http://127.0.0.1:4485` | controld's internal API |
| `RELAY_URL` | `http://127.0.0.1:4480` | Our relay |
| `RELAY_SIGNING_KEY` | unset: no token | Signs a token to watch each broadcast on our relay |
| `FORWARD_BIN` | `switch-tv-forward` | This crate's binary |
| `METRICS_ADDR` | unset: no metrics | |

`publish_token_file` in the configuration is read each time a process starts. On the
production server it is a systemd credential, a copy made when the unit starts, so restart the
unit after changing it. [deploy/tv](../../deploy/tv/README.md#another-vendors-relay) has the
unit and the steps.

At `/metrics`, by relay ID:

| Metric | Meaning |
|---|---|
| `switchtv_forward_broadcasts` | Broadcasts on offer at the vendor's relay |
| `switchtv_forward_starts_total` | Processes started |
| `switchtv_forward_failures_total` | Processes that ended while their stream was still live and public |

## Test

`make check-forward` checks this crate, and `make check-go` tests `forwardd` with a fake
process. `make e2e-forward` runs the whole path with two local relays, one of them standing in
for the vendor: it accepts draft 18 with a token in the address, as Cloudflare does, and
`control/internal/vendortest` imitates Cloudflare's token API. It uses five ports from 4640
(`FORWARD_E2E_PORT`).

Four runs on 2026-12-23, on one busy machine (load average 19 to 27):

| | Measured |
|---|---|
| Live on our relay to on offer at the vendor's, 40 streams | median 67 ms, longest 517 ms |
| A stream made private while live, until it is withdrawn | 23 to 373 ms |
| Every rung, the audio and the catalog read back from the vendor's relay | yes |
| Vendor's relay killed: no new viewers are sent there after | 13.1 s |
| Vendor's relay started again: on offer again after | 0.3 to 6.3 s |
| Vendor closes the session and the publish token changes: on offer again after | 0.8 to 1.2 s |
| Longest pause for a viewer of our relay through all of that | 76 ms, on one session |
| Old viewer token revoked, with the overlap set to 15 s | 15 s after it was last handed out |

## Cloudflare

Do not send viewers there yet. In spike S6, joining a stream late often gave no picture on
Cloudflare's relay ([results](../../spikes/s6-cloudflare/README.md)), and the web player joins
anew each time it renews its token, not only at the start. Repeat S6's `joins.sh` first.

What else differs from a relay of our own:

- A token covers the whole relay. Give the relay to this one purpose, so that every stream on
  it is public.
- Revoking a token stops new sessions. Sessions already open keep playing.
- Cloudflare's open-source relay (`draft-18-dev` at `14f2eb1`) ends the publisher's session
  30 seconds after the last viewer of any one track leaves, even while others watch. It then
  sends an UNSUBSCRIBE message, which draft 18 does not have, and moq-dev closes the session, as
  the draft tells it to for an unknown message. In a local run a stream with one viewer
  throughout was cut that way 30 seconds after another viewer left a rung, and was on offer
  again 1.3 seconds later. The relay S6 made in a Cloudflare account did not do this on
  2026-12-17.

In two such local runs, 11 of 13 command-line viewers got video from the forwarder's stream.
The other two joined as it was cut. The web player played it in both of its joins, after 0.6
and 0.8 seconds.
