# Managed relay on the production server

Issue #21. moq-relay runs on the production server as a system service at `relay.subcult.tv`, with a Let's Encrypt certificate.

| Who | Path | Transport |
|---|---|---|
| LAN browsers | `relay.subcult.tv` resolves to `$LAN_ADDRESS` (a record on the LAN's own DNS server) | WebTransport on UDP 443, or the WebSocket fallback on TCP 443 |
| Everyone else | `relay.subcult.tv` resolves to Cloudflare, then the tunnel, the edge server's Caddy and `$LAN_ADDRESS:4460` | WebSocket fallback only; Cloudflare's tunnel carries no UDP |

Watching and publishing both need a token signed by the relay's key (issue #26).
Viewers get a token for one broadcast from the control plane's session endpoint
(`GET /api/session`, [control](../../control/README.md#relay-sessions)); it lasts
at most 10 minutes and the player renews it. Publishers get a token for their
own broadcast. A streamer who [goes live from a browser](../../web/src/golive/README.md) gets
theirs from the control plane as well, for a few minutes at a time, and renews it on the open
connection. Only moq-lite 07 can do that, so `version` in [relay.toml](relay.toml) turns it on.

## Parts

| Part | Where |
|---|---|
| Relay | `switch-tv-relay.service`; config `/etc/switch-tv/relay.toml`; binaries in `/usr/local/lib/switch-tv/bin`, copied from `.tools/bin` |
| Auth server | `switch-tv-relay-auth.service` on `127.0.0.1:4440`; tokens only, nothing anonymous |
| Certificate | `switch-tv-relay-cert.timer` runs lego 5.7.0 twice a day. HTTP-01 challenges arrive through the tunnel at `$LAN_ADDRESS:4461`. Files in `/var/lib/switch-tv/acme/certificates/`; the relay reloads them by itself |
| Signing key | `/etc/switch-tv/relay-auth/signing.jwk` (root, 600) and `public.jwk` |
| Metrics | `127.0.0.1:9101` (`/metrics`, `/health`), loopback only ([deploy/monitoring](../monitoring/README.md)) |
| Caddy on the edge server | `relay.Caddyfile`, through `deploy/render.sh`, installed as `/srv/apps/management/config/caddy/sites/relay.Caddyfile` and imported at the end of the Caddyfile |
| Firewall on the production server | UDP and TCP 443 from `$LAN_SUBNET`; TCP 4460 and 4461 from `$EDGE_ADDRESS` |

The relay runs the same moq-dev build as everything else (`scripts/install-moq.sh`), so protocol versions stay pinned together.

## Install or upgrade

This needs the server's addresses in `/etc/switch-tv/site.env` ([deploy/tv](../tv/README.md#install-or-upgrade)); `$LAN_ADDRESS` and the other names here come from it.

```sh
scripts/install-moq.sh
sudo deploy/relay/install.sh
```

The script is idempotent. On first run it creates the `switch-relay` user and the signing key, and obtains the certificate before starting the relay.

## Apply the token requirement (#26)

Until the relay runs the units from #26 it lets anyone watch. To require tokens:

```sh
git pull                      # main with #26 merged
scripts/install-moq.sh
sudo deploy/relay/install.sh  # installs the new auth unit and restarts both services
```

Check that an anonymous viewer is refused and a signed one is served
(`test.hang` stands for any live broadcast):

```sh
moq --connect https://relay.subcult.tv/ --broadcast test.hang fetch catalog.json   # fails
token=$(sudo /usr/local/lib/switch-tv/bin/moq auth sign \
  --key /etc/switch-tv/relay-auth/signing.jwk --subscribe test.hang --ttl 5m)
moq --connect "https://relay.subcult.tv/?jwt=$token" --broadcast test.hang fetch catalog.json
```

After this, the watch page plays only when its control plane hands out tokens:
run `controld` with `RELAY_SIGNING_KEY=/etc/switch-tv/relay-auth/signing.jwk` and
`RELAY_URL=https://relay.subcult.tv`, as a user that can read the key, and build
the web app with `VITE_SESSION_URL=/api/session`. Publishers that used a prefix
token (`--publish live`) keep working until it expires.

To allow anonymous watching again, add `--public-subscribe ""` back to
`ExecStart` in `/etc/systemd/system/switch-tv-relay-auth.service`, then
`sudo systemctl daemon-reload && sudo systemctl restart switch-tv-relay-auth.service`.

## Publish

Sign a token for the broadcast, then pass it as the `jwt` query parameter. The
ingest gateway does this for each stream when given `RELAY_SIGNING_KEY`
([services/ingest](../../services/ingest/README.md#stream-keys)).

```sh
token=$(sudo /usr/local/lib/switch-tv/bin/moq auth sign \
  --key /etc/switch-tv/relay-auth/signing.jwk --publish live/test.hang --ttl 720h)
moq --connect "https://relay.subcult.tv/?jwt=$token" --broadcast live/test.hang import ...
```

Keep tokens out of shell history and logs.

## Check

```sh
ss -lntup | grep -E "$LAN_ADDRESS:(443|4460|4461)"     # LAN address only
curl -s https://relay.subcult.tv/certificate.sha256   # through the tunnel
curl -s --resolve relay.subcult.tv:443:$LAN_ADDRESS https://relay.subcult.tv/certificate.sha256  # direct, trusted certificate
```

## Health check

controld asks each relay in its [`DELIVERY_CONFIG`](../../control/README.md#several-relays)
whether it can take viewers. Use the relay's own `/health`, which moq-relay serves without a
token on its public HTTP listeners:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://relay.subcult.tv/health   # 200
```

- Give the public HTTPS name that viewers use, so that the check also covers DNS, the
  certificate and the listener. controld connects anew each time.
- Do not use the `[internal]` listener's `/health`, `/metrics` or `/nodes` here: it has no
  authentication and must stay on loopback. `/announced` needs a token, and
  `/certificate.sha256` is for self-signed development certificates.

`/health` says only that the process answers over HTTP. It stays 200 while UDP is blocked, the
auth server is down, the relay has lost its origin, or it drains before it stops (up to 10 s).
Only a player sees those: `failed` in its next request is how it gets another relay. For a deeper check, point `health_url` at anything on the
relay's machine that answers 2xx only when all is well.

To turn on several relays, write the file where the `switchtv` user can read it, with no secrets
in it, and name it in a drop-in, because `install.sh` rewrites `control.env`:

```sh
sudo systemctl edit switch-tv-control.service   # [Service] and Environment=DELIVERY_CONFIG=/etc/switch-tv/delivery.json
sudo systemctl restart switch-tv-control.service
```

Every relay of our own in the file must accept tokens signed by the key above. Another
vendor's relay takes [more steps](../tv/README.md#another-vendors-relay). To undo it, take
the line out with the same `systemctl edit` and restart.

## How busy a relay is

With a [`capacity`](../../control/README.md#a-full-relay) in `DELIVERY_CONFIG`, controld sends
new viewers elsewhere once the relay is full. It reads two of the relay's metrics for that, the
connected sessions and the bytes sent, which moq-relay counts only with its `[stats]` on.

- **On controld's machine**, `usage_url` is `http://127.0.0.1:9101/metrics`, the internal
  listener, which stays on loopback. The home relay's [relay.toml](relay.toml) has no `[stats]`,
  so turn them on in a drop-in and restart the relay, which drops its viewers and publishers for
  a moment:

  ```sh
  sudo systemctl edit switch-tv-relay.service   # [Service], Environment=MOQ_STATS_ENABLED=true and Environment=MOQ_STATS_NODE=home
  sudo systemctl restart switch-tv-relay.service
  ```

- **On another machine**, it is `https://<host>:8443/usage`, from the relayhealth that also
  answers `/health`. It passes on those two metrics and nothing else, and only to controld:
  how full we are would tell an attacker how much is left to fill. controld sends a token that
  is good for one host and one minute, signed with the relay's signing key, and relayhealth
  checks it against the public key the relay already has, so there is no new secret and no
  new port. Everyone else gets 401, viewers with their own tokens included. Those relays have
  their `[stats]` on ([tree-relay.toml](tree-relay.toml)). One set up before `/usage` existed
  needs `remote.sh` run again.

## Relays in other regions

Issue #75. One file describes the relays outside the homelab; see
[tree.example.json](tree.example.json). Each region has an origin relay, which gets every
broadcast from the home relay, and edge relays below it, which get them from the origin.
Viewers watch from the edges. A region with one server has only an origin, and viewers
watch from that.

```sh
node deploy/relay/tree.mjs tree.json list            # each relay and where its streams come from
node deploy/relay/tree.mjs tree.json config eu-1     # its relay.toml
```

The configuration is [tree-relay.toml](tree-relay.toml) with the relay's own settings filled
in. The home relay's configuration does not change: the others dial it, as viewers do.

- **Who may watch**: the same tokens as at home. Each relay has the public half of the
  signing key, so a token from the control plane works everywhere, and nothing is anonymous.
  A viewer sees only the broadcast its token names.
- **Who may publish**: nobody. A remote relay's copy of the public key carries a scope that
  refuses every token that publishes, including those the home relay takes. Its own
  credential, `peer.jwt`, lets it watch everything at home and publish nothing, so someone
  who takes over a remote relay can watch every broadcast but cannot send one home.
- **A lost edge**: its viewers have to go to another edge. The relays do not do that for them.
- **A lost origin**: every edge also has a link to the home relay, which carries nothing
  while the origin has the broadcast. The edge notices a dead origin after about 1 s and gets
  the broadcast from home. A subscription that was open does not continue: the viewer's
  picture stops until it subscribes again. The browser player does that when it tries MoQ
  again, 10 s after it changed to LL-HLS. While the origin is gone, home sends the broadcast
  once to each edge of that region instead of once to the region.

### Try it on one machine

```sh
make relay-tree    # home and two regions of one origin and two edges, until Ctrl-C
make e2e-tree      # the same tree under test, in about a minute
```

`make relay-tree` prints a watch command for each relay. Both use ports 4860 to 4886;
`--port` and `RELAY_TREE_PORT` move them.
[tree.e2e.mjs](tree.e2e.mjs) publishes one broadcast at home and checks that:

- it plays from all seven relays;
- each link carries it once, with 1 viewer an edge and with 10;
- the origin and an edge refuse anonymous viewers, tokens for another broadcast and
  publishers, and the home relay refuses a publisher with a relay's credential;
- the viewers of a killed edge move to the region's other edge;
- the edges of a killed origin serve the broadcast from home.

The viewers are the load test's headless ones with a list of two relays. They leave a relay
after 2 s without a picture, which is when the browser player gives up on one too. The player
cannot be given a list of relays yet; #82 has it ask for another.

### Measured

On the production server, 2026-12-23, 720p30 at 3 Mbps.

| Link, streams carried | 1 viewer an edge | 10 viewers an edge |
| --- | ---: | ---: |
| Home to both origins | 2.00 | 2.00 |
| Each origin to its two edges | 2.00 to 2.01 | 2.00 |
| Each edge to its viewers | 1.00 to 1.01 | 10.05 to 10.07 |

| Killed (`SIGKILL`), 5 viewers | Longest time without a picture |
| --- | ---: |
| An edge | 2.0 to 2.1 s |
| A region's origin, viewers rejoin the same edge | 2.0 s |
| An edge on a second machine, viewers there | 2.0 s |

All of that is the 2 s a viewer waits before it moves. When the origin came back, viewers saw
no pause over 75 ms.

Latency added by each hop is the difference between the arrival of the same pictures at two
viewers, one at each relay ([latency.mjs](latency.mjs), `loopback` and `netem`), in ms:

| Hop | Mean | Median | 95th percentile |
| --- | ---: | ---: | ---: |
| Home to an origin, loopback | 0.6 | 0 | 2 |
| Origin to an edge, loopback | 0.4 | 0 | 2 |
| Home to an origin, 30 ms each way | 31.3 | 31 | 34 |
| Home to an origin, 80 ms each way | 81.8 | 81 | 85 |
| Origin to an edge below those | 0.4 to 0.6 | 0 | 2 to 3 |

So a hop costs the delay of its link and 1 to 2 ms more. These are 30 s runs on a
host that was busy with other work (load average 84 for `loopback` and 25 for `netem`, on 24
threads). `netem` gave each region its own network namespace.

Two machines on one network, joined over the tailnet: home and one region on the first, the
other region on a 4-core machine from 2011. All viewers ran on the first, so one clock timed
them all and the figure for the hop to the second machine includes the way back.

| Hop | Mean | Median | 95th percentile |
| --- | ---: | ---: | ---: |
| Home to an origin on the same machine | 0.3 | 0 | 1 |
| That origin to its edge | 0.4 | 0 | 1 |
| Home to the origin on the second machine | 2.6 | 2 | 4 |
| That origin to its edges | 1.0 and 1.2 | 1 | 2 |

Not measured: relays on different networks, where loss and jitter add to the delay.

## A relay on a remote server

Issue #74. One command turns a fresh Debian 13 server into one of the relays above, and the
same command upgrades it:

```sh
deploy/relay/remote.sh deploy tree.json eu-1       # over SSH, as root@<the relay's host>
deploy/relay/remote.sh status tree.json eu-1
deploy/relay/remote.sh uninstall tree.json eu-1
```

Run it from the repository root on the production server, which has the signing key, as a
user who can use `sudo`. Anything after the relay's id goes to `ssh` in place of
`root@<host>`, such as `-p 2222 root@203.0.113.7`. It refuses a server that has the signing
key, because `uninstall` there would delete the production server's keys and services.

- **Binaries**: built here by `scripts/install-moq.sh` and copied, because a small server
  would take far longer to build them. They need an x86-64 server with glibc 2.39 or later,
  which Debian 13 has, and no newer CPU instructions. `setup.sh` runs each one before it
  changes anything.
- **Secrets**: the server gets the public half of the signing key and the credential for its
  link home. They go through SSH's standard input. The signing key stays here.
- **The link's credential** lasts a year. `status` shows until when. A deploy replaces it
  once half of the year is over, so **deploy each relay at least every six months**; a relay
  whose credential has expired loses its link and reports itself unhealthy. To make a stolen
  one useless, replace the signing key, which ends every token.
- **Certificate**: lego gets it from Let's Encrypt through port 80, and a timer checks it
  twice a day. The relay and the health endpoint take a renewed one without a restart.
- **Firewall**: an nftables table of its own that lets in the port SSH came in on, 443 on
  UDP and TCP, 80, 8443 and ICMP. Rules the server already has stay in force.
- **Metrics**: `ssh root@<host> curl -s http://127.0.0.1:9101/metrics`, on loopback only.

### Health

`https://<host>:8443/health` answers 200 while the relay can serve viewers, and 503 with the
reason otherwise. [relayhealth](../../control/cmd/relayhealth/main.go) checks that:

- the relay answers on TCP 443 with a certificate that browsers accept;
- the auth server answers;
- there is a link to the home relay, or to a region's origin that is healthy itself.

It does not check UDP 443. `/health` on the relay's own port is no substitute: it answers 200
as long as the process runs.

### Upgrades

A new build, or a changed configuration, starts a second relay that takes over the sockets.
The old one asks its viewers to reconnect and exits when they have, or after 10 s. Viewers
join again once. A run that changes nothing restarts nothing.

### Tested

[remote.e2e.mjs](remote.e2e.mjs) deploys to a fresh virtual machine with Debian's cloud image,
with Pebble in place of Let's Encrypt. CI does not run it. On 2026-12-23, on the production
server, at a load average of 17 to 68 on 24 threads:

| Step | Result |
| --- | --- |
| Fresh machine to a healthy relay | 20, 25 and 68 s in three runs |
| The same command again, 5 viewers | no restart, nobody rejoined |
| Upgrade between two builds, 5 viewers | each rejoined once; 0.16, 0.23 and 0.90 s without a picture at most |
| Renewed certificate | served on both ports, same process |
| Home relay stopped and started | 503, then 200 |
| Reboot | healthy again by itself |
| Uninstall | no file, user, unit or firewall rule left |

The two builds are different binaries of the same moq-dev revision. The viewers are headless;
how the browser player takes an upgrade is not tested. No relay has run outside the homelab
yet.

### Add a relay outside the homelab

1. Rent an x86-64 server with Debian 13 and your SSH key for root. A viewer takes about
   3.5 Mbps, so 1 Gbps carries about 250 and a month of 100 viewers all day is about 110 TB:
   look at the traffic allowance first.
2. If the provider has a firewall of its own, open TCP 22, 80, 443 and 8443 and UDP 443.
3. Point a DNS name at the server, such as `eu-1.relay.subcult.tv`, with an A record and, if
   it has IPv6, an AAAA record. In Cloudflare set it to **DNS only**: the proxy carries no UDP.
4. Copy `tree.example.json` to a file outside the repository, with `home` set to
   `https://relay.subcult.tv` and the server as its region's origin, without `edges`.
5. `ssh root@<host> true` once, to accept the server's key, then
   `deploy/relay/remote.sh deploy <tree file> eu-1`. It ends with `health ok`.
6. From a machine outside the homelab, check `curl https://<host>:8443/health` and play a live
   broadcast. `test.hang` stands for its name:

   ```sh
   token=$(sudo /usr/local/lib/switch-tv/bin/moq auth sign \
     --key /etc/switch-tv/relay-auth/signing.jwk --subscribe test.hang --ttl 10m)   # at home
   moq --connect "https://<host>/?jwt=$token" --broadcast test.hang export ts | ffplay -
   ```

7. `node deploy/relay/tree.mjs <tree file> delivery` prints the relays in the form of
   [DELIVERY_CONFIG](../../control/README.md#several-relays). Fill in each region's countries,
   save it where controld can read it, name that file in `DELIVERY_CONFIG` and restart
   controld.

From outside, `relay.subcult.tv` is Cloudflare's tunnel, which carries no UDP. The link home
then runs over WebSocket, which works but stalls on every lost packet, and every broadcast
watched in the region passes through the tunnel once. To give the link QUIC, forward UDP 443
to the production server for the remote relays' addresses only, allow them in its firewall,
and give those servers the homelab's public address for `relay.subcult.tv` in `/etc/hosts`.

## Roll back

```sh
sudo systemctl disable --now switch-tv-relay.service switch-tv-relay-auth.service switch-tv-relay-cert.timer
sudo ufw delete allow proto udp from $LAN_SUBNET to $LAN_ADDRESS port 443
sudo ufw delete allow proto tcp from $LAN_SUBNET to $LAN_ADDRESS port 443
sudo ufw delete allow proto tcp from $EDGE_ADDRESS to $LAN_ADDRESS port 4460,4461
```

On the edge server, restore `Caddyfile.before-switch-relay-<timestamp>` from the Caddy config directory, delete `sites/relay.Caddyfile` and reload Caddy. Remove the `relay.subcult.tv` record from the LAN's DNS server.
