# Moving to the IETF MoQ drafts (spike S12)

Issue [#85](https://github.com/subculture-collective/zaal/issues/85). Sources were read on **2026-12-23**. Nothing was run: this is a reading of specs, trackers, source and published test results. moq-dev was read at our pin (`650aae7`, 2026-12-04) and at main (`2527aa1`, 2026-12-23).

## Decision

**Do not move now.** Keep moq-lite with the hang catalog on our own paths, and keep reaching Cloudflare over moq-transport draft-18, as [S2](../../spikes/s2-format/README.md) and [S6](../../spikes/s6-cloudflare/README.md) set out. Moving would not add a vendor or a player we lack today.

**Move the transport when all of these are true:**

1. moq-transport has been sent to the IESG for publication, and MSF has passed working group last call.
2. Cloudflare's production relay and moq-dev negotiate that draft by default.
3. A third implementation publishes and plays media, including a late join, through both.
4. [`spikes/s6-cloudflare/joins.sh`](../../spikes/s6-cloudflare/README.md) passes on a provisioned Cloudflare relay.

Look again sooner if moq-dev drops moq-lite, or if a feature we need exists only on the IETF side. MSF's milestone is 2027-03-31, so the trigger is unlikely before then. Check at each phase gate.

## Where the drafts are

| Draft | Latest | Status |
|---|---|---|
| [moq-transport](https://datatracker.ietf.org/doc/draft-ietf-moq-transport/) | -23, 2026-11-02 | No working group last call found. Six revisions since May (18 to 23) |
| [MSF](https://datatracker.ietf.org/doc/draft-ietf-moq-msf/) | -02, 2026-11-15 | No last call found |
| [CMSF](https://datatracker.ietf.org/doc/draft-ietf-moq-cmsf/) | -02, 2026-12-16 | No last call found |
| [LOC](https://datatracker.ietf.org/doc/draft-ietf-moq-loc/) | -05, 2026-11-02 | No last call found |
| [moq-lite](https://datatracker.ietf.org/doc/draft-lcurley-moq-lite/) | -07, 2026-12-08 | moq-dev's individual draft, not a working group document |

The [working group's milestones](https://datatracker.ietf.org/group/moq/about/): send moq-transport to the IESG by 2026-12-31; MSF and LOC by 2027-03-31. The first looks unlikely to hold:

- At [IETF 127](https://datatracker.ietf.org/doc/minutes-127-moq/) (November) the editor reported 83 open transport issues, 15 of them needing substantial discussion before last call, and a target of draft-24 in January.
- Draft-23 changed the wire format again: control message lengths, `FORWARD` became `PAUSED` with the opposite meaning, and `REQUEST_OK` replaced other replies.
- On 2026-12-23 [moq-wg/moq-transport](https://github.com/moq-wg/moq-transport) had 62 open issues and 27 open pull requests; [moq-wg/msf](https://github.com/moq-wg/msf) had 19 open issues.

## Who speaks what

| Implementation | moq-transport drafts | Catalog | Source |
|---|---|---|---|
| moq-dev, our pin and main | 18, 20, 22 by default; 23 when asked. Prefers moq-lite | hang; reads and writes MSF, mostly drafts -00 and -01 | [standard.md](https://github.com/moq-dev/moq/blob/main/doc/concept/standard.md) |
| Cloudflare | 18 (recommended), 16, 14. No moq-lite | Carries any | [docs](https://developers.cloudflare.com/moq/), [feature matrix](https://developers.cloudflare.com/moq/feature-matrix/) |
| moxygen (Meta) | 16, 18, 22 (partial) | | [MoQVersions.h](https://github.com/facebookexperimental/moxygen) |
| imquic (Meetecho) | 16; 18 experimental | | [README](https://github.com/meetecho/imquic) |
| Google libquiche | 16 | | [source](https://github.com/google/quiche/tree/main/quiche/quic/moqt) |

So draft-18 is common to moq-dev, Cloudflare and moxygen today.

Client-to-relay results from the [interop runner](https://englishm.github.io/moq-interop-runner/) (generated 2026-12-23, target draft-18; passed/run). The tests are mostly of control messages, not media playback, and some pairs negotiated draft-22.

| Client ↓ / Relay → | moq-dev | Cloudflare's moq-rs (draft-18) | moxygen |
|---|---|---|---|
| moq-dev (JavaScript) | 32/32 | 24/24 | 24/24 |
| moq-dev (Rust) | 24/32 | 17/24 | 18/24 |
| moq-rs (draft-18) | 14/72 | 54/54 | 24/54 |
| moxygen | 28/28 | 18/21 | 18/21 |

Some of the moq-rs → moq-dev failures are a refused handshake to a public relay, not a protocol fault.

Cloudflare's production relay is not usable for viewers yet. S6 found late joins failing and publisher sessions closing 30 seconds after the last viewer left. Its open issues include [late joiners getting no catalog or keyframe](https://github.com/cloudflare/moq-rs/issues/241), [draft-18 `SUBSCRIBE_OK` without the largest object](https://github.com/cloudflare/moq-rs/issues/321) and [`SUBSCRIBE_NAMESPACE` from a moq-dev client closing the session](https://github.com/cloudflare/moq-rs/issues/243). Its relay is still a free beta.

No browser has a built-in MoQ player. Playback is JavaScript over WebTransport and WebCodecs whichever protocol is used.

## What moving costs

There are two separate moves. **Transport** (moq-lite to moq-transport) keeps the hang catalog. **Catalog** (hang to MSF) can come later or never. Cloudflare already carries our hang catalog, so only the transport matters for a second vendor.

| Part | Transport move | Catalog move |
|---|---|---|
| Relay (`deploy/relay/relay.toml`) | None to accept drafts 18, 20 and 22: the version list has them. Shorten it only to refuse moq-lite | None |
| Ingest (`services/ingest`) | `--connect-version` on each `moq` process | Publish `.msf` names or MSF catalogs; our names end `.hang`, so control, tokens and players change with them |
| Transcoder (`services/transcode`) | Version flag | **Blocked:** `moq transcode` reads and writes only the hang catalog |
| Packager (`services/packager`) | Version flag. Test `moq fetch` of the newest group: moq-dev refuses some fetches at the live edge over moq-transport | Parse MSF instead of hang; `moq export --catalog-format msf` exists |
| Recorder (`services/recorder`) | Version flag | New catalog parsing and wall clock |
| Player (`web/player`) | A version option in `moq.ts`. Bandwidth estimate is lost, so rung choice needs another signal | New catalog and clock code (`clock.ts`) |
| Load viewer (`tools/load`) | Same Rust client: version option | Catalog parsing |
| Tokens (`control`) | Ours travel in the URL as `?jwt=`, which should not change; untested | None |
| Chat sync, clips, VOD | None | They read the catalog clock: check against MSF |

The transport row is small configuration plus the losses below and testing. The catalog move is new code in most parts and needs upstream transcoder support.

## Gains and losses

**Gains:** relays and tools from other vendors could carry and serve our streams without moq-dev, once they are stable. A second implementation of the protocol would exist if moq-dev stalled.

**Not gained:** Cloudflare (already reachable, over the same moq-dev build), browser players (none), lower latency (nothing found that says so).

**Losses**, per moq-dev's [interop notes](https://github.com/moq-dev/moq/blob/main/rs/moq-net/INTEROP.md):

| Feature we use, or get with moq-lite-07 | Over moq-transport |
|---|---|
| Bandwidth estimate (PROBE) for the player's rung choice | None: the protocol has no PROBE |
| Publisher identity, for failover between routes (moq-lite-07; we are on 06) | Not carried |
| Newest publisher of a name takes over (the Stage mix) | Not defined by the draft, which has a relay subscribe to every matching publisher. moq-dev keeps one publisher per path; which one wins over moq-transport is untested, and another vendor's relay may behave otherwise |
| Fetching the newest group (packager) | Partly: whole-group fetches and ranges past the live edge are refused |
| Announcements (player token handover, relay `/announced`) | Present (`PUBLISH_NAMESPACE`, `SUBSCRIBE_NAMESPACE`); Cloudflare closes the session for moq-dev's `SUBSCRIBE_NAMESPACE` |
| Hop lists for clustering | A moq-dev extension; kept between our own relays, unknown to others |
| New moq-dev features | moq-dev says its moq-transport support is "frozen at what a third-party implementation needs"; new features go to moq-lite |

## A cost we pay anyway

Moving the moq-dev pin to 0.22 or later, for any reason, brings [breaking changes](https://github.com/moq-dev/moq/blob/main/doc/setup/upgrade.md): moq-lite-07 becomes the default, token grants become path prefixes, moq-transport drafts 14–17, 19 and 21 are dropped, the catalog clock moves to `sync.clock` (our player already reads both), and auth servers upgrade before relays. Our pin predates the 0.22.0 release by two days, so check each against it. This is separate from the decision above.

## Not found

- A last call announcement for any of the drafts (the mail archive refused the search).
- A Cloudflare changelog for MoQ, or a date for general availability or a newer draft.
- A published plan by moq-dev to retire moq-lite.
- Media-level interop results between moq-dev, Cloudflare and moxygen.
