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
own broadcast.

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
- Do not use the `[internal]` listener's `/health`, `/metrics` or `/nodes`: it has no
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

Every relay in the file must accept tokens signed by the key above. To undo it, take
the line out with the same `systemctl edit` and restart.

## Roll back

```sh
sudo systemctl disable --now switch-tv-relay.service switch-tv-relay-auth.service switch-tv-relay-cert.timer
sudo ufw delete allow proto udp from $LAN_SUBNET to $LAN_ADDRESS port 443
sudo ufw delete allow proto tcp from $LAN_SUBNET to $LAN_ADDRESS port 443
sudo ufw delete allow proto tcp from $EDGE_ADDRESS to $LAN_ADDRESS port 4460,4461
```

On the edge server, restore `Caddyfile.before-switch-relay-<timestamp>` from the Caddy config directory, delete `sites/relay.Caddyfile` and reload Caddy. Remove the `relay.subcult.tv` record from the LAN's DNS server.
