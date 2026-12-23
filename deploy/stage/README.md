# Stage rooms on the production server

Issue #62. One `livekit-server` 1.13.11 process on the production server, single node, no Redis, as spike S7 chose ([spikes/s7-stage](../../spikes/s7-stage/README.md)). A streamer opens a room on the stage page (`/stage.html`) and sends guests an invite link; the control plane hands out the join tokens ([control](../../control/README.md#stage)). Nothing here is installed yet: the owner runs the steps below.

| Who | Path |
|---|---|
| Signalling | `wss://stage.subcult.tv` → Cloudflare tunnel → Caddy on the edge server → `$LAN_ADDRESS:7880` |
| Media | Browsers straight to `$LAN_ADDRESS`: UDP 7882, or TCP 7881 when UDP is blocked |

Media goes straight to the production server's LAN address, so only guests on the LAN can join. Guests outside it need a forwarded port or TURN, which is a later decision.

## Parts

| Part | Where |
|---|---|
| Server | `switch-tv-stage.service`, a dynamic user; binary `/usr/local/lib/switch-tv/bin/livekit-server`, copied from `.tools/bin` |
| Config | `livekit.yaml`, installed as `/etc/switch-tv/stage/livekit.yaml`: signalling on `$LAN_ADDRESS:7880`, media on `enp7s0` and `$LAN_ADDRESS` only, at most 10 participants a room, front-row viewers included |
| API key and secret | `/etc/switch-tv/stage/keys.yaml` (root, 600), key `switch-tv`, made on first install. systemd hands it to the service as a credential |
| Caddy on the edge server | `stage.Caddyfile`, installed as `/srv/apps/management/config/caddy/sites/stage.Caddyfile` |
| Firewall on the production server | TCP 7880 from `$EDGE_ADDRESS`; UDP 7882 and TCP 7881 from `$LAN_SUBNET` |

`rtc.tcp_port` (7881) listens on every address whatever `bind_addresses` says, so the firewall is what keeps it to the LAN. The UDP buffers LiveKit wants are already raised to 8 MiB by `/etc/sysctl.d/60-moq.conf` from the relay.

## Install

On the production server, from a checkout of `main`, with its addresses in `/etc/switch-tv/site.env` ([deploy/tv](../tv/README.md#install-or-upgrade)):

```sh
scripts/install-livekit.sh
sudo deploy/stage/install.sh
```

The script is idempotent: an upgrade reruns both lines.

Open the ports to the LAN only:

```sh
sudo ufw allow proto tcp from $EDGE_ADDRESS to $LAN_ADDRESS port 7880
sudo ufw allow proto udp from $LAN_SUBNET to $LAN_ADDRESS port 7882
sudo ufw allow proto tcp from $LAN_SUBNET to $LAN_ADDRESS port 7881
```

TLS for signalling, as for the relay's WebSocket fallback:

1. On the edge server, save the output of `deploy/render.sh deploy/stage/stage.Caddyfile` as `/srv/apps/management/config/caddy/sites/stage.Caddyfile`, keep a copy of the Caddyfile as `Caddyfile.before-switch-stage-<timestamp>`, import the new site at its end and reload Caddy.
2. Add the public hostname `stage.subcult.tv` to the Cloudflare tunnel, pointing at the edge server's Caddy as `relay.subcult.tv` does.

Give the control plane the server and its secret. [deploy/tv](../tv/README.md) runs controld on the production server with these settings:

```sh
LIVEKIT_URL=wss://stage.subcult.tv
LIVEKIT_API_KEY=switch-tv
LIVEKIT_API_SECRET=<the value after "switch-tv: " in /etc/switch-tv/stage/keys.yaml>
```

Copy the secret from file to file, for example `sudo cut -d' ' -f2 /etc/switch-tv/stage/keys.yaml` into an environment file of mode 600; do not paste it into a terminal or a chat.

Record the service, the three firewall rules, the Caddy site and the rollback in the private operations notes, with the date and the checks below.

## Check

```sh
systemctl status switch-tv-stage.service
ss -lntup | grep livekit                    # $LAN_ADDRESS:7880 and $LAN_ADDRESS:7882; 7881 on every address
curl -s http://$LAN_ADDRESS:7880/              # OK, from the edge server
curl -s https://stage.subcult.tv/           # OK, through the tunnel
```

Then, as a streamer, open `/stage.html`, press Join my stage, check the picture and the level meter, press Go on stage, make an invite link and open it on two other LAN machines. Each guest checks their own camera and microphone, then joins. Each should see and hear the others. A link with its last character changed should be refused.

Before joining, host and guest see their camera, choose a camera and a microphone, and watch a level meter. Two buttons join with the microphone muted or the camera off. If the browser blocks both devices, Go on stage stays off and the page says to allow them in the site settings; Try again asks again. With only a microphone a person can join with audio only. In the room, Mute microphone and Turn camera off keep the track published, so the tile stays and shows the person's name while the camera is off; the two selects switch devices without leaving. The chosen devices are kept in the browser (`zaal-stage-camera`, `zaal-stage-microphone`).

The streamer's page puts Mute and Remove on each guest's tile. Remove asks first, disconnects the guest and revokes the invite they joined with; Mute silences their microphone, and they can unmute themselves. controld does both through LiveKit's RoomService, at the address of `LIVEKIT_URL` with `ws` read as `http` and `wss` as `https`, as for the front row, so `https://stage.subcult.tv/twirp/` must reach LiveKit (the Caddy site above proxies the whole host). No new setting or firewall rule. Each call carries a one-minute token signed with the API secret that grants room admin for that one room. To check: with a guest on stage, press Mute on their tile and Remove after it; the guest's page should say who did it, and the invite link should then say it is unknown, revoked or expired. See [control/README.md](../../control/README.md#muting-and-removing-guests).

## Measure guest-to-guest delay on the LAN

The e2e test (`web/e2e/stage.spec.ts`) measured it on loopback only. On the LAN, the acceptance criterion is under 300 ms. One way that needs no code: show a millisecond clock (such as a phone's stopwatch) to guest A's camera, put it beside guest B's screen, and photograph both. The difference between the clock and its picture on B's screen is glass to glass, camera and display included, so it overstates the network part. Take ten photos and record the median in #62. `chrome://webrtc-internals` on guest B shows the round-trip time and the jitter buffer delay of each incoming stream, for comparison.

## Roll back

```sh
sudo systemctl disable --now switch-tv-stage.service
sudo rm /etc/systemd/system/switch-tv-stage.service && sudo systemctl daemon-reload
sudo ufw delete allow proto tcp from $EDGE_ADDRESS to $LAN_ADDRESS port 7880
sudo ufw delete allow proto udp from $LAN_SUBNET to $LAN_ADDRESS port 7882
sudo ufw delete allow proto tcp from $LAN_SUBNET to $LAN_ADDRESS port 7881
```

On the edge server, restore `Caddyfile.before-switch-stage-<timestamp>`, delete `sites/stage.Caddyfile` and reload Caddy. Remove `stage.subcult.tv` from the tunnel. `/etc/switch-tv/stage` can stay; it holds only the config and the key.

## The mix

While guests are on camera, [services/mixer](../../services/mixer/README.md) mixes the room into the stream's broadcast through a mix port on the ingest; the streamer's own feed returns when they leave (#66). On the production server it runs as `switch-tv-mixer.service`, from [deploy/tv](../tv/README.md).

## Run locally

`make stage` runs LiveKit on `127.0.0.1:4473` (signalling) and 4474 (UDP media) with the development key `devkey` and the secret from `scripts/stage-secret.sh`. `make control` gives controld the same key and `LIVEKIT_URL=ws://127.0.0.1:4473`. With `make dev` running too, open <http://localhost:5180/stage.html> as a streamer.
