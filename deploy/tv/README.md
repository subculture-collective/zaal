# zaal.subcult.tv on the production server

Issue #134. Everything the phase 2 exit show needs, as system services on the production server, beside the relay ([deploy/relay](../relay/README.md)) and LiveKit ([deploy/stage](../stage/README.md)) already running there. The owner chose:

- the product site and the web app at `https://zaal.subcult.tv`, through the Cloudflare tunnel and Caddy on the edge server (Home answers `/`, the player answers `/watch/…` and `/?broadcast=…` and the product site answers `/about` and `/docs/`; [front.Caddyfile](front.Caddyfile) has the routes);
- everything on the production server, Postgres and NATS included;
- streamers and Stage guests on the LAN only.

```
browser ── Cloudflare tunnel ── the edge server's Caddy ── $LAN_ADDRESS:4700 web front (Caddy on the production server)
                                                  ├── /                     the built pages
                                                  ├── /@…, /watch/…, /clips/… the same entry with a link preview, from controld
                                                  ├── /api/…                controld 127.0.0.1:4701 (VOD and clips too)
                                                  ├── /connection/websocket Centrifugo 127.0.0.1:4705
                                                  └── /hls/…                packager 127.0.0.1:4707, or the edge in front of it (deploy/hlsedge)
browser ── relay.subcult.tv (MoQ) and stage.subcult.tv (LiveKit), as before
streamer on the LAN ── SRT or RTMP ── ingest on $LAN_ADDRESS ── relay
```

## Client address verification

The checked-in proxy files support rate limiting. **Leave address recording
off.** They supply no private proof of a tunnel-only route.

1. Cloudflare supplies `CF-Connecting-IP` on the tunnel path. The edge server's Caddy
   ([zaal.Caddyfile](zaal.Caddyfile)) passes it to the production server. The site file alone
   cannot establish that only the tunnel reached the edge server or that Cloudflare
   replaced a client-supplied value.
2. The production server admits the edge server on port 4700. For `/api/*`,
   [front.Caddyfile](front.Caddyfile) overwrites `X-Forwarded-For` with
   `CF-Connecting-IP` and forwards to controld on loopback. With `TRUST_PROXY`,
   auth.ClientIP uses the last XFF entry for rate limits. Without a usable
   entry it falls back to the socket peer, which can be the front itself.
   Neither that fallback nor agreement between two copies proves provenance.
3. `/connection/websocket` uses a separate reverse proxy to Centrifugo on
   4705 without the API header rewrite. The HTTP diagnostic and chat token
   cannot verify the socket address, reconnects or existing connections.
   Treat those paths as unverified until the gateway has its own trusted
   contract. Never substitute the chat service, MoQ relay or Stage peer.

Before considering [collection](../../control/README.md#private-address-matching),
verify that the edge replaces spoofed headers, the edge server accepts only that tunnel
for this route and the hop to the production server cannot be bypassed or modified. On the
verified path only, the final front must **overwrite** `X-Zaal-Proxy-Token`
with the private `ADDRESS_PROXY_TOKEN` on the loopback hop for the diagnostic
and chat-token endpoints. Strip any incoming token on all other paths. Never
send the secret to clients, analytics, access logs or the WebSocket gateway.
Pin `ADDRESS_PROXY_PEER` to the actual socket peer and maintain
`ADDRESS_EXCLUDE_CIDRS` with every public infrastructure range, including the
CDN and relay. Keep verification disabled if these guarantees are uncertain.

With recording still off, test with disposable accounts on an isolated copy.
Check that only the intended route reports `reliable: true`. Both address
headers must contain one identical IP after normalization. Missing, repeated,
conflicting or alternative claims, private addresses and excluded networks
must fail. Confirm that a direct request and a forged client header cannot
select a match. Recheck after routing or CDN changes. The local regression
test runs with `cd control && go test -count=1 ./auth -run '^TestAddressProxy$'`.

### Temporary ban ingress

**Leave IP bans off.** The checked-in routes do not satisfy this contract.
Before activation, get owner approval for the
[scope, 5-minute to 24-hour limit and recovery](../../control/README.md#temporary-ip-bans).
Qualify both paths independently on a disposable stack.

1. Apply the tunnel and peer checks above to every covered HTTP endpoint,
   admin preview and confirmation, and every WebSocket upgrade. On the
   authenticated ingress strip client `Forwarded`, `X-Real-IP`, `True-Client-IP`,
   `CF-Connecting-IPv6`, `CF-Pseudo-IPv4`, `X-Zaal-Socket-Proof` and proxy token.
   Disable pseudo IPv4 rewriting. Require one authoritative edge address,
   overwrite CF and XFF with it and replace the token on the final private hop.
   Never use a supplied chain or proxy fallback. Unverifiable actions fail
   closed. Keep body, header, SQL parameter and gateway trace logging off.
2. Route `/connection/websocket` through **controld** on the same trusted peer
   as HTTP. Set `IP_BAN_GATEWAY` to Centrifugo's private loopback address and
   port on controld. Keep Centrifugo, chatd and the internal API inaccessible
   to clients. Set `CENTRIFUGO_RPC_PROXY_HTTP_HEADERS=X-Zaal-Socket-Proof`
   on Centrifugo. Leave emulated headers disabled. Only the server creates
   this signed header, from the current upgrade. The gateway retains it for
   that connection and forwards it privately on RPCs. Neither the chat token
   nor an earlier HTTP observation supplies the address.
3. Set the same independent random 32-byte hex `IP_BAN_KEY` on all controld
   instances. Set `IP_BANS=true` on every controld and chatd together.
   Ensure chatd reaches the private `CONTROL_INTERNAL_URL`. Drain old sockets
   on activation. A connection without proof can read and appeal but sends
   fail until a verified reconnect. Keep keys consistent through restarts.
   Before key rotation let active bans and previews end, disable enforcement,
   replace the key everywhere and reconnect clients. Old codes cannot match
   under a new key.
4. Test a forged header, an existing socket, reconnects, a shared address,
   another network, expiry, revocation and a channel appeal. Run
   `cd control && go test -count=1 ./auth ./chat -run 'TestTemporaryIPBans|TestSocketBan'`
   with the pinned chat binaries. These tests use local proxies and gateways.
   They cannot establish trust in the deployed tunnel or front.

## Parts

| Unit | Listens on | What |
|---|---|---|
| `switch-tv-web` | `$LAN_ADDRESS:4700` | Caddy 2.11.9 (pinned by SHA-256 in `install.sh`): the pages from `web/dist` with the cross-origin isolation headers, and the routes above. Config `front.Caddyfile`, installed as `/etc/switch-tv/web/Caddyfile` |
| `switch-tv-control` | `127.0.0.1:4701`, internal API `127.0.0.1:4702` | controld, as user `switchtv`. Viewer tokens for `https://relay.subcult.tv`, Stage tokens for `wss://stage.subcult.tv`, LL-HLS at `/hls/{broadcast}/index.m3u8`, past broadcasts from R2 |
| `postgresql` | Unix socket, `127.0.0.1:5432` | Debian's Postgres 17. Database `switchtv`, owned by role `switchtv` (peer authentication) |
| `switch-tv-nats` | `127.0.0.1:4704` | nats-server with JetStream, data in `/var/lib/private/switch-tv-nats` |
| `switch-tv-chat` | `127.0.0.1:4706` | The chat service |
| `switch-tv-chat-gateway` | `127.0.0.1:4705` | Centrifugo; accepts the site's origin and the mixer's page only |
| `switch-tv-chat-gateway@<port>` | `127.0.0.1:4761` to `4767` | [More chat gateways](#more-chat-gateways), none by default |
| `switch-tv-chat-link@<id>` | none | The tunnel to a [chat gateway on another server](../chat/README.md#gateways-on-other-servers). None by default. With it on, NATS also listens on `127.0.0.1:4768` and the chat service on `127.0.0.1:4769` |
| `switch-tv-ingest` | per streamer, below | `ingest.sh` and `ingestd`; checks stream keys with controld |
| `switch-tv-transcode` | none | `moq transcode` with VA-API, as user `switchtv`. One transcoder, with no [standby](../../services/transcode/README.md#standby); to have one, run a second elsewhere and set `TRANSCODE_STANDBY=1` for both |
| `switch-tv-packager` | `127.0.0.1:4707`, MediaMTX on `127.0.0.1:4708` and 4709/udp | LL-HLS of each streamer, and of `probe.hang` so the default watch page has a fallback |
| `switch-tv-hlsedge` | `127.0.0.1:4717` | Off by default. With [signed LL-HLS URLs](../hlsedge/README.md) on, the web front's `/hls/` goes here instead of to the packager |
| `switch-tv-recorder` | none | Every rendition to R2, from `/etc/switch-tv/recorder/r2.env` |
| `switch-tv-mixer` | none | One headless Chromium a streamer on `http://$LAN_ADDRESS:4700/compositor.html`, mixing their Stage room into their broadcast |
| `switch-tv-backup.timer` | none | The nightly [backup](#backup) |
| `switch-tv-forward` | none | `forwardd`, public streams to another vendor's relay. Installed and **not enabled** ([below](#another-vendors-relay)) |
| `switch-tv-probe`, `-probe-stream`, `-probe-packager` | `$TAILNET_ADDRESS:9107`, `$LAN_ADDRESS:4463` | The test stream `probe.hang` and the production server's probe, from [deploy/probe](../probe/install.sh) ([monitoring](../monitoring/README.md#probes-and-alerts)) |

Every service that signs relay tokens (controld, ingest, transcoder, packager, recorder) gets `/etc/switch-tv/relay-auth/signing.jwk` as a systemd credential; the key stays root-only. Metrics are on loopback, as [deploy/monitoring](../monitoring/README.md#what-each-component-serves) lists: 9102 controld, 9103 ingest, 9104 MediaMTX, 9105 Centrifugo (further gateways serve theirs on their own port), 9106 chat, and 9101 the relay; when they are on, 9108 is the LL-HLS edge and 9109 `forwardd`. Nothing scrapes them. The probe's (9107) is on the tailnet address, for Uptime Kuma on the monitoring host.

### Streamers and their ports

A listener bridges one broadcast, so each streamer has their own ports. `install.sh` takes the lower-case display names in `STREAMERS` (up to 5) and writes `/etc/switch-tv/streams.env`. The streamer at position *i* (from 0) gets:

| Port | Protocol | Who |
|---|---|---|
| 4710 + 10*i* | SRT, UDP | LAN |
| 4711 + 10*i* | WHIP, TCP and UDP | closed by the firewall |
| 4712 + 10*i* | RTMP, TCP | LAN |
| 4713 + 10*i* | Stage mix, loopback | the mixer |

So the first streamer sends to `srt://$LAN_ADDRESS:4710?streamid=<key>` or `rtmp://$LAN_ADDRESS:4712/live` with their stream key, made in the Channel section of the producer desk, `https://zaal.subcult.tv/desk#channel`, once they have the streamer role ([control](../../control/README.md#run-locally) shows `set-role`; on the production server run it as below). Each is transcoded, packaged, recorded and mixed.

**AV1 rungs** are off. To turn them on, write `/etc/switch-tv/av1.env`, which the transcoder and the packager both read, and restart those two while nobody is live:

```sh
sudo tee /etc/switch-tv/av1.env <<'EOF'
TRANSCODE_AV1=1
# TCP on loopback. MediaMTX's SRT port has the same number over UDP.
MEDIAMTX_RTMP_PORT=4709
EOF
sudo systemctl restart switch-tv-transcode switch-tv-packager
```

They are encoded on the CPU for as long as a stream is live, and need Debian's `libsvtav1enc2`. Read [the cost](../../services/transcode/README.md#av1) first. To turn them off, delete the file and restart the two again.

The Channel section shows each streamer their own SRT and RTMP addresses with Copy buttons, and says they work from the LAN only. controld reads the ports from `INGEST_STREAMS` in `streams.env` (`switch-tv-control.service` loads it) and the address from `INGEST_HOST=$LAN_ADDRESS` in the unit, the same address as `INGEST_BIND` in the ingest unit. A streamer with no slot is told ingest is not set up for them yet. After changing `STREAMERS`, restart `switch-tv-control` (`install.sh` does).

```sh
sudo -u switchtv env DATABASE_URL='postgres://switchtv@/switchtv?host=/run/postgresql' \
  /usr/local/lib/switch-tv/bin/controld set-role <email> streamer
```

### Secrets

Made on the host by `install.sh`, root-only (600), never printed:

| File | Holds |
|---|---|
| `/etc/switch-tv/chat/token-secret` | The chat token secret |
| `/etc/switch-tv/chat/gateway.env` | The same secret, for Centrifugo |
| `/etc/switch-tv/control/control.env` | The chat secret, the two-factor key, LiveKit's API secret (copied from `/etc/switch-tv/stage/keys.yaml`), and the relay URL the directory reads, with a token that may watch every broadcast for a year; each run signs a new one |
| `/etc/switch-tv/control/two-factor-key` | `TWO_FACTOR_KEY`, which seals two-factor secrets in the database. Keep it; the [backup](#backup) holds it apart from the database: a new key stops every enrolled authenticator app (backup codes still work) |
| `/etc/switch-tv/probe-*.env` | The probe's relay tokens ([deploy/probe](../probe/install.sh)) |

Email goes to files in `/var/lib/switch-tv-control/mail` until `/etc/switch-tv/control/mail.env` (root, 600) sets `BREVO_API_KEY`; then controld sends through Brevo. Viewers cannot confirm their address before that, so create it before the show and restart `switch-tv-control`. The sender must be one Brevo has verified: the default, `info@subcult.tv`, is not, so the production server's file also sets `MAIL_FROM=noreply@subcult.tv`.

Deck summaries are off by default. The optional file
`/etc/switch-tv/control/ai.env` (root, mode 600) selects the provider.
The installer leaves this file alone. Leave production unconfigured pending
the owner's provider, price and budget decision (#633).

- `AI_API` selects `anthropic` (default, Messages) or `openai` (Chat Completions).
  `AI_MODEL` defaults to `claude-haiku-5-5`. Set it to a model the chosen server supports.
- `AI_BASE_URL` defaults to `https://api.anthropic.com` or `https://api.openai.com`.
  Supply the server root, including any proxy prefix. Controld appends
  `/v1/messages` or `/v1/chat/completions`. Only use a trusted server without
  browsing tools. An explicit local endpoint can use HTTP and omit the key.
- `AI_KEY_FILE` points to the key file. Keep the source file root-only (0600).
  For a keyed provider, a systemd service drop-in can supply
  `LoadCredential=deck-ai:/etc/switch-tv/control/ai.key` and
  `Environment=AI_KEY_FILE=%d/deck-ai` under `[Service]`. In that case omit
  `AI_KEY_FILE` from ai.env so the service reads its private credential copy.
  Restart controld to load changes, after reloading systemd if the unit changed.
- `AI_PRICES` is a JSON object keyed by exact model name. Each entry
  needs both `input` and `output`, nonnegative integer microdollars per
  **thousand** tokens (at most 2,147,483,647 each). Use single quotes around
  the JSON in the environment file. The test fixture
  `AI_PRICES='{"fixture":{"input":500,"output":2000},"local":{"input":0,"output":0}}'`
  illustrates the format. Use the actual provider rates for the configured
  model. Missing entries and invalid tables disable dispatch.
- For a priced model set `AI_MONTHLY_BUDGET` in whole **microdollars**.
  One US dollar equals 1,000,000 microdollars. For a zero-price model set
  `AI_MONTHLY_CALLS` in whole calls instead. These are platform limits.
  Limits must be integers from 0 through 9,007,199,254,740,991. Zero,
  missing or invalid active limits stop calls. Set channel limits separately
  in Moderation. Restart controld after editing the file.

See [deck permissions and failure handling](../../control/README.md#deck-ai-summaries).

Channel emotes need a bucket: until `/etc/switch-tv/control/emote.env` (root, 600) sets `EMOTE_S3_*`, uploads of emotes, avatars, banners and alert images and sounds answer 503. On the production server it names the R2 bucket `zaal-emotes` ([control/README.md](../../control/README.md#emotes)). Like `mail.env`, `install.sh` never writes it; restart `switch-tv-control` after changing it.

Streamers can send their recordings to YouTube once `/etc/switch-tv/control/youtube.env` (root, 600) sets `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET`, which [control/README.md](../../control/README.md#recordings-on-youtube) says how to make; until then the dashboard does not offer it. `install.sh` never writes this file either.

controld reads past broadcasts with the recorder's R2 key. The control plane's README asks for a read-only key instead: put one in `/etc/switch-tv/control/r2-read.env` and point the `EnvironmentFile` line of `switch-tv-control.service` at it.

### Related reports

Leave `DECK_SEARXNG_URL` unset to disable related reports. To enable them,
set it in the same protected `ai.env` to the HTTPS origin of a trusted
self-hosted SearXNG instance. Only numeric loopback addresses may use HTTP.
Omit credentials, paths, queries and fragments. Restart controld to reload it.
An invalid origin disables search.

Enable JSON in SearXNG's `search.formats` and configure news engines for
[POST /search](https://docs.searxng.org/dev/search_api.html). Review which
engines receive headlines and how they log queries. Controld refuses redirects
and limits responses to 512 KiB and five seconds. There is no public fallback.
See [related reports](../../control/README.md#related-reports) for permissions
and caching.

### Viewer signups

Check public status with `curl -fsS https://zaal.subcult.tv/api/auth/sign-up/status`.
To pause registrations on the production server, run `sudo touch /etc/switch-tv/signups.paused`
and confirm the response is `{"open":false}`. Check both signup forms and confirm
existing viewers can still log in and recover accounts. When the cause is fixed,
remove that marker with `sudo rm /etc/switch-tv/signups.paused` and confirm
`{"open":true}`. Neither change requires a restart. Pending verification links
continue to work.

Start with 5–10 willing viewers while a moderator is available. Registration
is public, so limiting announcements does not restrict access. Over the first
24 hours compare registration and verification counts with Brevo deliveries,
bounces and remaining allowance. Check server errors and abuse reports at
info@subcult.tv. Pause for delivery failures, abuse threatening recovery mail
or insufficient moderation. Repeat the affected check before expanding.

```sh
curl -fsS http://127.0.0.1:9102/metrics | grep '^switchtv_signup_requests_total'
sudo journalctl -u switch-tv-control --since '24 hours ago' --grep='signup mail budget low'
```

The counters group requests by operation and HTTP status. A registration 202
does not prove delivery or a new account. The service logs a warning when
fewer than four local signup attempts remain. This [limit](../../control/README.md#viewer-registration)
resets at restart and leaves recovery outside the signup budget. Check provider
credits separately because all transactional mail uses the same allowance.

### Firewall

| Rule | Why |
|---|---|
| TCP 4700 from `$EDGE_ADDRESS` to `$LAN_ADDRESS` | The edge server's Caddy reaches the web front |
| UDP 4710,4720,4730,4740,4750 from `$LAN_SUBNET` | SRT ingest |
| TCP 4712,4722,4732,4742,4752 from `$LAN_SUBNET` | RTMP ingest |
| TCP 9107 on `tailscale0` from the monitoring host `$MONITOR_ADDRESS` | Uptime Kuma reads the probe's metrics |

NATS and the chat service are on loopback without authentication. Centrifugo takes NATS credentials only in its broker URL, which it logs, so NATS has none: any process on the production server could post chat messages or lift bans ([deploy/chat](../chat/README.md#before-this-leaves-a-development-machine)).

## Install or upgrade

On the production server, from a checkout of `main`. Check `free -h` and `df -h` first; the first build takes 10 minutes or more.

The server's own addresses and backup folders are settings, not part of the repository. The first time, copy [deploy/site.env.example](../site.env.example) to `/etc/switch-tv/site.env` and fill it in; the relay and Stage installers read it too. Files here name the settings as `@LAN_ADDRESS@`, and the installers fill them in with [deploy/render.sh](../render.sh). To install one file by hand, use the script's output, never the file itself. The commands below use the same names, so run `source /etc/switch-tv/site.env` first.

```sh
systemd-run --user --scope -p Slice=batch.slice deploy/tv/build.sh
sudo NODE="$(mise which node)" STREAMERS="<name> ..." deploy/tv/install.sh
```

`build.sh` builds as you, into the checkout: the pinned moq, nats-server, Centrifugo and MediaMTX, the Go and Rust services, the web app for `https://zaal.subcult.tv` (`TV_ORIGIN` changes it) and the mixer's Chromium. `install.sh` copies all of it and the product site (`site/`) to `/usr/local/lib/switch-tv`, installs Postgres 17 if missing, makes the secrets, installs and restarts the units, installs the probe and adds the firewall rules. It is idempotent; leave out `STREAMERS` to keep the list. The relay and LiveKit are not restarted.

Then, on the edge server:

1. Render `zaal.Caddyfile` (`deploy/render.sh deploy/tv/zaal.Caddyfile`) and save the output as `/srv/apps/management/config/caddy/sites/zaal.Caddyfile`, keep a copy of the Caddyfile as `Caddyfile.before-zaal-<timestamp>`, import the new site at its end and reload Caddy. It sends the whole site to `$LAN_ADDRESS:4700`.
2. The tunnel's `*.subcult.tv` rule already covers `zaal.subcult.tv`.

Until 2026-12-07 the app was at `tv.subcult.tv` (the edge server `sites/tv.Caddyfile`). That name was retired when the app moved here; passkeys made there do not work on the new origin, so those users sign in with their password and add a passkey again.

On the monitoring host, add the Uptime Kuma monitors for the probe ([deploy/monitoring](../monitoring/README.md#watch-the-probe-in-uptime-kuma)). Until 2026-12-11 this step set up Prometheus and Grafana there; an install from before then leaves a Grafana login and firewall rules that the [rollback](#roll-back) removes.

Record the units, ports, firewall rules and rollback in the private operations notes, with the date and the checks below.

### More chat gateways

One chat gateway runs unless `/etc/switch-tv/site.env` sets `CHAT_GATEWAYS`, from
2 to 8. With several, one of them can stop or be restarted while the others keep
its viewers in chat ([deploy/chat](../chat/README.md#several-gateways)). The next
`install.sh` starts `switch-tv-chat-gateway@4761` and up beside the first gateway
and gives the front [chat-gateways.caddy](chat-gateways.caddy), which sends each new
connection to the gateway with the fewest. `install.sh` restarts the front, as
every install does, and that closes every chat connection once.

After that, one more needs no restart of anything:

```sh
sudo systemctl enable --now switch-tv-chat-gateway@4762   # the third; then 4763, up to 4767
curl -s http://127.0.0.1:4762/health
```

The front finds it within 5 seconds. Connections that are already open stay where
they are. Set `CHAT_GATEWAYS` to the new number too, or the next install stops it.
Until that install the new gateway takes as many viewers as each of the others, on
top of the [limit](#how-many-can-chat).
To stop one, use `systemctl disable --now` on its unit and lower the number; its
viewers reconnect to the others. To go back to one, remove the setting and
install.

### How many can chat

**20,000 viewers at once**, all gateways together. The next one is refused, reads
"Chat is not available right now. Trying again." and joins when somebody leaves; the
picture and the rest of the site do not notice. A viewer with two pages open counts
twice. The front cannot tell who is asking, so a moderator, the producer desk or an
alert box that connects while chat is full waits like everyone else.

The limit protects the site. Chat and the pages reach the front by the same path, and
without a limit a full chat takes all of it. More gateways on this server do not widen
the path:

| Part of the path | Holds | What else needs it |
|---|---|---|
| The tunnel to the edge server's Caddy | 28,232 connections (`net.ipv4.ip_local_port_range`) | every site on the edge server |
| The edge server's Caddy to `$LAN_ADDRESS:4700` | the same number | pages, `/api`, and one or two for each LL-HLS viewer |
| The front to each gateway | the same number, for each | nothing |

These are worked out from the settings, not measured. The front's files are no longer a
limit: it may open 1,048,576, and a viewer takes two.

To let more in, widen the path first and then raise the limit:

1. On both servers, set `net.ipv4.ip_local_port_range` in a file in `/etc/sysctl.d`,
   for example to `16384 65535`, which holds 49,152. Services that listen on a port in
   that range go into `net.ipv4.ip_local_reserved_ports`. A Caddy or tunnel in a
   container has settings of its own.
2. Set `CHAT_CONNECTIONS` in `/etc/switch-tv/site.env`, about 8,000 below that
   number, and install. Every gateway gets an equal share, so when one of several
   stops, the others have room for their own shares only.

Past about 40,000, [put gateways on other servers](../chat/README.md#gateways-on-other-servers),
which viewers reach without passing the edge server or the front.

### Test the front

Two tests run the real front in front of real gateways. One adds a gateway and kills
one. The other fills chat and visits the site. Run them after changing `front.Caddyfile`
or `chat-gateways.caddy`:

```sh
cd control && CADDY_BIN=/usr/local/lib/switch-tv/bin/caddy go test -count=1 ./chat -run '^TestFront'
```

## Check

```sh
systemctl is-active switch-tv-{nats,chat,chat-gateway,control,web,ingest,transcode,packager,recorder,mixer,probe,probe-stream,probe-packager}
curl -s -D - -o /dev/null http://$LAN_ADDRESS:4700/ | grep -i cross-origin   # both isolation headers
curl -s http://$LAN_ADDRESS:4700/api/directory                               # live channels
curl -s http://$TAILNET_ADDRESS:9107/metrics | grep '^switchtv_probe_up'      # 1 on both tiers
curl -s https://zaal.subcult.tv/api/directory                             # through the tunnel, once the edge server serves it
```

While a streamer is live, `http://$LAN_ADDRESS:4700/hls/<name>.hang/index.m3u8` lists the source, 720p, 480p and 360p (with [signed URLs](../hlsedge/README.md) on it answers 403; ask the packager itself, `http://127.0.0.1:4707/<name>.hang/index.m3u8`), and after they stop, `/api/vods?broadcast=<name>.hang` lists the recording.

What was checked on the production server on 2026-12-05, with a test streamer publishing an ffmpeg test pattern over SRT from the production server to `$LAN_ADDRESS:4710`:

- Sign-up, email confirmation from the mail file, the streamer role, a stream key, an invite link and a chat token, all through `http://$LAN_ADDRESS:4700/api`.
- The stream was listed in the directory; the transcoder, packager and recorder took every rendition.
- Headless Chromium on the watch page played it over LL-HLS (start-up 0.2 to 0.3 s, latency 2.5 to 3.0 s), and over MoQ through `relay.subcult.tv` at $LAN_ADDRESS once the page was granted local network access (latency 0.14 to 0.35 s).
- A chat message from the test account reached a guest connection through the front in 34 ms and was in history.
- A headless guest joined the Stage room from an invite, over UDP 7882; the mixer went on air while the guest was on camera and off air when they left, and the viewer stayed on MoQ.
- A 4-minute broadcast was recorded to R2, listed as a past broadcast, and played on `vod.html` at 1280×720.
- Both probe tiers played, and every metrics address answered.

Not checked: anything through the tunnel (the edge server's site was not installed yet), a real streamer's OBS, and a guest on another machine.

### Known problems

- **Chrome's Local Network Access.** The page comes from a public address (Cloudflare), and `relay.subcult.tv` resolves to `$LAN_ADDRESS` on the LAN. Chrome 156 blocks a public page from reaching a private address unless the viewer allows it, so LAN viewers get a permission prompt; if they refuse, or in a browser that cannot ask, the player falls back to LL-HLS after its timeout. Viewers outside the LAN reach the relay through Cloudflare and are not affected. WebRTC to LiveKit was not blocked. Accepted by the owner on 2026-12-06: the audience watches over the internet, so LAN viewers use LL-HLS.
- **Latency readings during the Stage mix** were about 26.9 s instead of under 1 s, and returned to normal when the mix ended. The picture played; the mix's catalog clock is probably off. Not investigated.
- **The transcoder's first rungs** logged about 300 warnings a second (`transcode fetch failed err=old`) from the recorder's first export of each rung, until the recorder restarted. Not seen again after that.

## Link previews

`/@<channel>`, `/watch/<channel>`, `/watch/<channel>/recordings/<id>` and `/clips/<id>` open the same app entry as every other page, but with their own title, description and picture in it, for readers that run no JavaScript. The front rewrites those paths to `/card/…` on controld (the `@cards` route in [front.Caddyfile](front.Caddyfile)), which reads the entry from `WEB_ENTRY`, set in `switch-tv-control.service`, and fills in the tags ([control](../../control/README.md#page-cards)). It reads the file on every request, so replacing `web/dist` alone needs no restart. `/card/…` itself is not public.

If controld is down, answers an error, or takes over 250 ms to connect or 1 s to answer, the front serves the plain entry from `web/dist` instead, with the site's general preview. The page then opens as it always did. So the order of an upgrade does not matter: an older controld answers 404 and an older build has no place for the tags, and both give the plain entry.

Check, from the production server:

```sh
curl -s http://$LAN_ADDRESS:4700/@<channel> | grep -E 'canonical|og:'
```

The test of these rules runs the real front, and needs the Caddy that `install.sh` installs. CI has none and skips it, so run it after changing `front.Caddyfile`:

```sh
cd control && CADDY_BIN=/usr/local/lib/switch-tv/bin/caddy go test -count=1 ./card -run '^TestFront$'
```

## Another vendor's relay

`switch-tv-forward` publishes live public streams to a MoQ relay that someone else runs, and
controld sends viewers there ([how it works](../../services/forward/README.md)). It is off, and
for Cloudflare it should stay off until S6's late joins work
([why](../../services/forward/README.md#cloudflare)). To turn it on for a Cloudflare relay with
the ID `cloudflare-eu`:

1. In the Cloudflare account, make a relay for this purpose alone. Keep one of its tokens that
   can publish and revoke the others.
2. Make an API token with the MoQ edit permission for that account and nothing else.
3. Put both on the server. `sudoedit` keeps them out of the shell's history:

   ```sh
   sudo install -d -m 700 /etc/switch-tv/vendors /etc/switch-tv/vendors/publish
   sudoedit /etc/switch-tv/vendors/publish/cloudflare-eu   # the publish token
   sudoedit /etc/switch-tv/vendors/cloudflare-api          # the API token
   sudo chmod 600 /etc/switch-tv/vendors/publish/cloudflare-eu /etc/switch-tv/vendors/cloudflare-api
   ```

4. Write `/etc/switch-tv/delivery.json` (mode 644, no secrets) with our own relay and
   [the vendor's](../../control/README.md#another-vendors-relay), at weight 0.
5. Run `sudo systemctl edit switch-tv-control.service` and add these lines, then restart
   controld:

   ```ini
   [Service]
   Environment=DELIVERY_CONFIG=/etc/switch-tv/delivery.json
   LoadCredential=cloudflare-api:/etc/switch-tv/vendors/cloudflare-api
   ```

6. Run `sudo systemctl enable --now switch-tv-forward.service`.
7. With a stream live, check that `switchtv_forward_broadcasts` is 1 at
   `http://127.0.0.1:9109/metrics` and that
   `switchtv_relay_viewer_token_expires_timestamp_seconds` is there at
   `http://127.0.0.1:9102/metrics`. Watch the stream on the vendor's relay itself.
8. Our own relays always come first, so even now viewers go to the vendor when ours are down
   or failed them, and at weight 0 only when no other relay is healthy. To send new viewers
   there while ours are healthy, give the vendor's relay a weight above 0 and ours 0.

To undo it, run `sudo systemctl disable --now switch-tv-forward.service`, which withdraws the
streams. New viewers stop going there within 3 seconds, and players leave at their next
renewal. Then take the relay out of `delivery.json`, restart controld, and revoke the relay's
tokens and the API token in the Cloudflare account.

## Analytics

The edge server's Caddy adds Rybbit to every page of `zaal.subcult.tv` (the `rybbit_*` snippets in [zaal.Caddyfile](zaal.Caddyfile)), as site `c97ba037dff7` of the Rybbit on the second host: page views, web vitals, errors, clicks, copies and session replays. Pages loaded from the production server directly, such as the mixer's compositor, do not load it.

Replays mask every input by default. Anything else that shows a secret takes its props from `secret()` in `web/src/components/secret.ts`: replays leave the element out, and a copy from it is not tracked. Today that is the stream key, the two-factor key, its QR code and the backup codes, the temporary IP ban panel and the Stage invite link. Addresses that carry a secret drop it as the page reads it: Stage invites (kept in the page's history entry for a reload) and emailed sign-in links. The one exception is a link that confirms a new email address, opened while signed out: it stays in the address, and only its signed-in owner can use it.

## Backup

`switch-tv-backup.timer` runs `backup.sh` at about 03:30. It keeps 14 nights in `BACKUP_DIR` on the production server and in `BACKUP_REMOTE_DIR` on a second server, encrypted to the key in `BACKUP_RECIPIENT_FILE` (all in `/etc/switch-tv/site.env`):

| File | Holds |
|---|---|
| `db/zaal-db-<time>.dump.age` | The database, without the rows of `qoe_events`, `address_observations`, `evasion_decisions` and `ip_bans` |
| `config/zaal-config-<time>.tar.zst.age` | `/etc/switch-tv`: every setting and secret, the two-factor key included |

Not backed up: recordings and clips' video (in R2), playback statistics, and chat, whose history and bans are in NATS.

The second server needs the directory once: `sudo install -d -o "$BACKUP_SSH_USER" -m 700 "$BACKUP_REMOTE_DIR"`.

To restore, with the recovery key at hand, put the settings back first, so `install.sh` keeps the two-factor key instead of making a new one:

```sh
age -d -i <recovery key> zaal-config-<time>.tar.zst.age | sudo tar --zstd -xpf - -C /etc
sudo systemctl stop switch-tv-control
sudo -u postgres dropdb --if-exists switchtv && sudo -u postgres createdb -O switchtv switchtv
age -d -i <recovery key> zaal-db-<time>.dump.age | sudo -u postgres pg_restore -d switchtv
sudo systemctl start switch-tv-control
```

On a new host, run `install.sh` after the first line: it makes the Postgres roles that the dump names.

## Roll back

```sh
sudo deploy/tv/rollback.sh            # PURGE=1 also drops the database, the secrets and the switchtv user
```

It stops and removes every unit above, the firewall rules, the binaries and the files in `/usr/local/lib/switch-tv` that this install added, the Postgres settings and the textfile directory's ACL. It leaves the relay, LiveKit, `/etc/switch-tv/relay-auth`, `/etc/switch-tv/stage` and `/etc/switch-tv/recorder/r2.env`, and Postgres 17 itself (`sudo apt-get purge postgresql-17` removes it).

On the edge server, restore `Caddyfile.before-switch-tv-<timestamp>`, delete `sites/tv.Caddyfile` and reload Caddy.
