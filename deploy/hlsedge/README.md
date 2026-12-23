# LL-HLS edge and signed URLs

Issue [#77](https://github.com/subculture-collective/zaal/issues/77). `hlsedge` stands between viewers and the [packager](../../services/packager/README.md): it serves a stream only to someone with a token for it, and asks the packager for each file once however many viewers want it. One static binary does both, on the production server or beside a relay anywhere else. A commercial CDN can take its place in front ([below](#a-commercial-cdn)).

**It is off by default.** Without it `/hls/` is open and controld hands out plain URLs, as before.

```
viewer ── /hls/<token>/alice.hang/… ── web front ── hlsedge 127.0.0.1:4717 ── packager 127.0.0.1:4707
viewer ── /<token>/alice.hang/… ── hlsedge on another server ── the web front's /hls/<token>/alice.hang/…
viewer ── /<token>/alice.hang/… ── a CDN ──────────────────────── the web front's /hls/<token>/alice.hang/…
```

## Tokens

controld signs a token for one broadcast and puts it in `hls_url`, before the broadcast's name ([control](../../control/README.md#ll-hls-urls)):

```
/hls/1798009860.<signature>/alice.hang/index.m3u8
     └ when it expires, Unix seconds
```

- **In the path**, because playlists name their files by relative URLs. Every request then carries the token by itself, in hls.js and in Safari's own player, which can add nothing to the URLs it derives.
- **Ed25519**, so an edge holds public keys and can sign nothing. A server rented from someone else, or taken over, cannot hand out streams. An edge accepts several keys, so a new one can be added before the old one is dropped.
- **An hour long** (`HLS_TOKEN_TTL`, 5 minutes to 24 hours). The player asks for a new one after three quarters of it and moves to it between two requests, so the picture does not notice, and a control plane that is down for less than 15 minutes stops nobody ([web/player](../../web/player/README.md#signed-ll-hls-urls)).

Why not something else:

| Instead | Why not |
|---|---|
| A token for a whole evening | A copied URL works all evening |
| A few minutes, as the relay's | Every LL-HLS viewer then stops minutes after controld does. A copied URL that works for an hour is the price |
| An expired token stays good for a session that is already playing | An edge would have to remember sessions, and a CDN cannot |
| A secret shared with each edge (HMAC) | Whoever reads it on any edge can sign for all of them. Some CDNs' built-in tokens work only this way; then the key is that CDN's alone |

A token says which stream, not who watches: viewers who ask in the same minute get the same one. Anyone can get one from `/api/session`, which needs no account. So this stops other sites from playing a stream by its URL and makes copied links go stale; it does not keep a stream private.

## What the edge does

- **Refuses** a missing, expired, changed or borrowed token with 403, before it looks at its cache.
- **Leaves the token out of the cache key**, with every query parameter but the playlist's `_HLS_msn`, `_HLS_part` and `_HLS_skip`. So all viewers share one copy, and nobody can add `?x=1` to reach the packager.
- **Asks once.** Viewers who wait for the same playlist state, or for the part a playlist hints at, wait for one request. A viewer who leaves does not stop it for the others.
- **Keeps files in memory**, up to `HLS_EDGE_CACHE_MIB`, the least used going first: parts and segments 30 s, a playlist asked for by number 6 s, `index.m3u8` 1 s, a plain playlist 0.1 s, a missing file or a failed origin 1 s. Files are passed on once they have arrived whole.
- **Tells caches in front** how long to keep a file (`Cache-Control`), never past the token in its URL, and how old it is (`Age`, which low-latency players use).
- **`/healthz`** answers 200 while the origin does and 503 otherwise, and asks it at most once a second.

nginx and Caddy cannot do this by configuration. Caddy has no cache. nginx has `proxy_cache_lock`, but the requests that wait look again only every 500 ms ([ngx_http_file_cache.c](https://github.com/nginx/nginx/blob/master/src/http/ngx_http_file_cache.c), read 2026-12-23), longer than a part lasts, and its `secure_link` checks an MD5 of a shared secret.

| Variable | Meaning | Default |
|---|---|---|
| `HLS_EDGE_KEYS` | Public keys tokens may be signed with, separated by spaces | required |
| `HLS_EDGE_ORIGIN` | The packager, or with `HLS_EDGE_FORWARD_TOKENS` another edge | `http://127.0.0.1:4470` |
| `HLS_EDGE_FORWARD_TOKENS` | `true` keeps the token in the origin's URL, for an origin that checks it too. Such an edge refuses a token in its last 30 s, so that its origin never does | `false` |
| `HLS_EDGE_LISTEN` | Address to serve on | `127.0.0.1:4474` |
| `HLS_EDGE_TLS_CERT`, `HLS_EDGE_TLS_KEY` | PEM files, to serve HTTPS and HTTP/2 itself. Read again when they change | plain HTTP |
| `HLS_EDGE_CACHE_MIB` | Files kept in memory. A 6 Mbps stream with three rungs takes about 45 MiB | `256` |
| `HLS_EDGE_HEALTH_PATH` | What `/healthz` asks the origin for, which must answer 200 | an edge's `/healthz`; of the packager, any answer |
| `METRICS_ADDR` | Address for Prometheus metrics at `/metrics` | none |

The metrics are `switchtv_hlsedge_*`: requests by kind and result (`hit`, `coalesced`, `miss`), refusals by reason, requests to the origin by kind and status, bytes sent, bytes held and viewers waiting. Tokens are never logged.

## Try it locally

With `make dev`, `make ingest`, `make transcode` and `make packager` running ([packager](../../services/packager/README.md#run)):

```sh
make hls-edge    # makes .tools/hls-signing.jwk the first time
token=$(.tools/bin/hlsedge-4474 sign -key .tools/hls-signing.jwk live.hang)
curl -s "http://127.0.0.1:4474/$token/live.hang/index.m3u8"
```

To have controld sign the URLs, start it with the same key (`make dev` and `make control` both need `RELAY_SIGNING_KEY` for this, see [control](../../control/README.md#relay-sessions)):

```sh
HLS_SIGNING_KEY=$PWD/.tools/hls-signing.jwk \
  HLS_URL='http://127.0.0.1:4474/{token}/{broadcast}/index.m3u8' make control
```

## Turn it on in production

While nobody is live, after `deploy/tv/build.sh` and `deploy/tv/install.sh`:

```sh
sudo deploy/hlsedge/install.sh on
```

This makes a key in `/etc/switch-tv/hls/` (root only; the nightly backup covers it), starts `switch-tv-hlsedge`, points the web front's `/hls/` at it and gives controld the key, through a drop-in for each of the two units. It restarts controld and the web front only. It then checks that the front refuses a playlist without a token and serves one with it, and turns itself off if not. Later runs of `deploy/tv/install.sh` keep it on and up to date.

`sudo deploy/hlsedge/install.sh off` opens `/hls/` again and hands out plain URLs. The key stays.

Everything else that reads the packager goes around the front, so it keeps working without a token:

| Reader | Reads |
|---|---|
| Viewers' players | `hls_url`, from controld: signed |
| controld's live stills | `127.0.0.1:4707` (`STILL_HLS_URL`) |
| The probe here and on the second host | A packager of its own, `$LAN_ADDRESS:4463`, which has `probe.hang` only |
| The recorder, the Stage mixer, clips | The relay, not HLS |
| Past broadcasts and clips | `/api/…` and the recordings' bucket |

The packager itself listens on loopback, so closing the front's path closes the only way in from outside.

## An edge on another server

A server with a public address and a certificate, for example one that already runs a relay. Nothing on it is secret.

1. Turn signed URLs on in production (above). `install.sh` prints `HLS_EDGE_KEYS=…` for this.
2. Copy `.tools/bin/hlsedge` there as `/usr/local/lib/switch-tv/bin/hlsedge` (it is static: any x86-64 Linux) and [switch-tv-hlsedge.service](switch-tv-hlsedge.service) to `/etc/systemd/system/`. Write `/etc/switch-tv/hls/edge.env`:

   ```sh
   HLS_EDGE_LISTEN=:8444
   HLS_EDGE_ORIGIN=https://zaal.subcult.tv/hls
   HLS_EDGE_FORWARD_TOKENS=true
   HLS_EDGE_KEYS=<as printed>
   HLS_EDGE_TLS_CERT=/var/lib/switch-tv/acme/certificates/<name>.crt
   HLS_EDGE_TLS_KEY=/var/lib/switch-tv/acme/certificates/<name>.key
   ```

   A [remote relay](../relay/README.md) holds port 443 and, for its health, 8443, so the edge takes 8444, or an address of its own. That relay's firewall (`/etc/switch-tv/relay.nft`) lets in only its own ports: add this one. The unit runs as a user of its own, which cannot read the relay's certificate: beside a relay, add a drop-in with `DynamicUser=no` and `User=switch-relay`.
3. Open the port, start the unit and check `https://<name>:8444/healthz`: 200 means that it reaches production's edge through the front.
4. Send viewers there: `sudo HLS_URL='https://<name>:8444/{token}/{broadcast}/index.m3u8' deploy/hlsedge/install.sh on` on the production server. `HLS_URL=` (empty) brings them back.

Every request of the far edge is one stream's file once, whatever its audience: about 12 requests a second and the stream's own bitrate for each rendition someone watches.

## A commercial CDN

[docs/research/ll-hls-cdn-2026-12.md](../../docs/research/ll-hls-cdn-2026-12.md) compares six and recommends Bunny first and Amazon CloudFront second. [cdn/bunny.mjs](cdn/bunny.mjs) is the check for Bunny; [cdn/token.mjs](cdn/token.mjs) does the work with web standards alone, so it fits any CDN whose scripts run before its cache. The CDN's origin is the web front's `/hls`, with the token: production's edge checks it again and gathers the CDN's own locations into one.

What the owner does, for Bunny:

1. Turn signed URLs on in production.
2. Open an account. Its acceptable use policy asks for notice before a live event with over 10,000 viewers at once, and for consent before live sport.
3. Make a pull zone on the **Volume** tier with origin `https://zaal.subcult.tv`. Turn on **Request Coalescing** and **Vary Cache: URL Query String** (it ignores queries by default, which would give every playlist reload the same answer). Leave the cache time to the origin's headers.
4. Make a **middleware** script from the bundle (the command is in `bunny.mjs`), with `HLS_EDGE_KEYS` and `HLS_ORIGIN_FOLDER=/hls`, link it to the zone and turn on **Run script before cache**. Without that last switch the script never runs on a cached file.
5. Point a name such as `hls.subcult.tv` at the zone (DNS) and give it a certificate there.
6. Check before any viewer goes there, with `token=$(sudo /usr/local/lib/switch-tv/bin/hlsedge sign -key /etc/switch-tv/hls/signing.jwk probe.hang)`:
   - `https://hls.subcult.tv/$token/probe.hang/index.m3u8` answers 200; without the token, 403, also for a part that is already cached;
   - a second token for the same file answers `CDN-Cache: HIT`, so the token is not in the cache key;
   - 200 viewers do not multiply the origin's requests: run [edge-count.mjs](../../tools/load/edge-count.mjs) with the CDN's URL and production's metrics (`127.0.0.1:9108`);
   - [latency.mjs](../../services/packager/latency.mjs) stays under 4 s. Bunny does not document LL-HLS, so this decides.
7. Send viewers there: `sudo HLS_URL='https://hls.subcult.tv/{token}/{broadcast}/index.m3u8' deploy/hlsedge/install.sh on`.

## Two CDNs

controld can split viewers between several CDNs by weight, and moves new ones off a CDN that
fails ([control](../../control/README.md#several-cdns) has the rules and the file's format). It is
off until `DELIVERY_CONFIG` names a file with `cdns` in it.

What the owner does, once the first CDN has passed the checks above:

1. Open an account with a second vendor, on another network than the first. The comparison
   recommends CloudFront.
2. Set it up as the first: the same origin, with playlist queries in the cache key, a name of its
   own in DNS with a certificate, and our token checked before the cache.
   [cdn/token.mjs](cdn/token.mjs) does that where scripts have Ed25519. CloudFront Functions do
   not, and nothing here is written for them yet. A CDN can also do without a script if the token
   stays in its cache key: production's edge then still refuses a bad one. But viewers share a
   token only within a minute, so each location may fetch a file up to 60 times instead of once.
   Neither way has been tried.
3. Run the checks of step 6 above against its name.
4. Write `/etc/switch-tv/delivery.json`, readable by the `switchtv` user, or add `cdns` to the one
   that is there. Start the second CDN small, and list production's own edge with weight 0: it
   takes private streams, and everyone if both CDNs fail while it does not.

   ```json
   {
     "cdns": [
       {"id": "bunny", "vendor": "bunny", "url": "https://hls.subcult.tv/{token}/{broadcast}/index.m3u8", "weight": 19},
       {"id": "cloudfront", "vendor": "cloudfront", "url": "https://hls2.subcult.tv/{token}/{broadcast}/index.m3u8", "weight": 1},
       {"id": "edge", "vendor": "own", "url": "https://zaal.subcult.tv/hls/{token}/{broadcast}/index.m3u8", "weight": 0}
     ]
   }
   ```

5. `sudo systemctl edit switch-tv-control.service`, add `[Service]` and
   `Environment=DELIVERY_CONFIG=/etc/switch-tv/delivery.json`, and restart it. controld refuses to
   start on a mistake in the file (`journalctl -u switch-tv-control`).
6. `curl -s http://127.0.0.1:9102/metrics | grep switchtv_cdn_` must show every CDN healthy, with
   `ok` counting up and no `offline`: that would mean `probe.hang` is not on the air. Then raise
   the second CDN's weight.

To empty a CDN, give it weight 0 and restart controld. The last viewers leave within an hour, when
their URLs run out. To undo all of it, take the line out again.

**Proved** with two edges in place of two CDNs, in front of a real packager:

```sh
make e2e-cdn                                                    # two failures, asserted
node deploy/hlsedge/steering.mjs --failure errors --share 0.2   # one, by hand
```

[steering.mjs](steering.mjs) lets ten viewers a second arrive, three quarters of them for the first
CDN, makes that one fail and reports how long it still gets new ones.

On one machine shared with other work (load average 19 to 98 on 24 CPUs), on 2026-12-23:

| The first CDN | Threshold | It still got new viewers for | Runs |
| --- | --- | --- | --- |
| refuses connections | 10 % | 6 to 8 s | 3 |
| takes requests and never answers | 10 % | 14 s | 1 |
| answers 404 for a stream the other has | 10 % | 10 s | 1 |
| answers 20 % of requests with 503 | 10 % | 22 s | 1 |
| answers 30 % of requests with 503 | 10 % | 8 to 22 s | 7 |
| answers 50 % of requests with 503 | 10 % | 12 s | 1 |
| refuses connections | 50 % | 22 s | 1 |
| takes requests and never answers | 50 % | 26 s | 1 |

It got new viewers again 85 s after it was started again (2 runs). In one of the seven runs at 30 %
a single request for the playlist through the other CDN failed afterwards. The script did not record
the answer then, and it did not happen again in five more runs, so the cause is not known. It now
prints the answer of the CDN (`played`) and of the packager (`origin`).

## Check in Safari

Playwright's WebKit is not Safari, and no Mac runs these tests, so the owner checks this once signed URLs are on. While a stream is live, or with `probe.hang`:

1. On a Mac, open Safari's Web Inspector (Develop menu) on the Network tab and then `https://zaal.subcult.tv/?broadcast=probe.hang`. If it plays over MoQ, add an [Inspector Bootstrap Script](https://webkit.org/web-inspector/inspector-bootstrap-script/) with `delete window.WebTransport` and reload, or use an iPhone below iOS 26.4. **Settings → Stats for nerds** must say `ll-hls` and a delay of 2 to 4 s.
2. In the Network tab every `/hls/` request has a token in its path and answers 200.
3. Leave it playing for 65 minutes. The token in the path changes after about 45, and the picture does not stop.
4. Safari's own player, which old iPhones use: open the `hls_url` that `https://zaal.subcult.tv/api/session?broadcast=probe.hang` returns, with `https://zaal.subcult.tv` in front, in Safari's address bar. It must play for a few minutes. In the Web Inspector, the parts' URLs carry the token too.
5. Remove the token from that address: 403.

## Measured

On the production server on 2026-12-23, beside other work (the load average is in each table), with a 720p30 stream over SRT, its ladder and the packager.

**Requests.** `edge-count.mjs` for 45 s: headless players that follow the source and the sound with blocking reloads and fetch every part.

| Viewers | Requests to the edge, a second | Its requests to the origin, a second | Capture to receipt, median (p95) | Errors | Load |
|---|---|---|---|---|---|
| 1 | 12 | 12 | 686 ms (697) | 0 | 48 to 36 |
| 200 | 2,400 | **12** | 737 ms (788) | 0 | 36 to 26 |
| 200 on a second machine, beside an edge of its own | 2,400 | **12** | 862 ms (934) | 0 | 1.5 there |

Twelve is one for each part and one for each playlist state: three a second, for picture and for sound. `go test ./hlsedge` holds this for 200 viewers with a token each, counted at the origin.

An edge needs the bandwidth of its audience. With the 200 viewers here and the edge on the second machine, some 600 Mbit/s had to come back over an encrypted link of 1 Gbit/s, and they fell 6 s behind and got errors for parts that were gone; 40 viewers over the same link were 730 ms behind without one.

**Latency.** [latency.mjs](../../services/packager/latency.mjs), glass to glass: hls.js with its own settings in headless Chromium, 20 s for each rendition, no stall in any.

| Rendition | From the packager | Through the edge | Through an edge on a second machine |
|---|---|---|---|
| 720p (source) | 1699 ms | 1605 ms | 1613 ms |
| 480p | 1814 ms | 1620 ms | 1629 ms |
| 360p | 1614 ms | 1519 ms | 1594 ms |
| hls.js's choice | 1544 ms | 1585 ms | 1560 ms |
| Load | 60 | 30 | 24 |

hls.js settles anywhere in a band of about a second from one start to the next, so the differences say nothing; the edge adds no delay that shows here. The watch page's player holds 2.5 s instead of hls.js's own target: through the edge, with tokens that lasted 12 s, `make e2e` had it 2.6 to 2.8 s behind over 30 s, without a stall.

The second machine was on the same local network, so nothing here shows an edge or a CDN across the internet.
